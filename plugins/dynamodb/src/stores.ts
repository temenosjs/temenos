import {
  DeleteCommand,
  PutCommand,
  QueryCommand,
  type QueryCommandInput,
  UpdateCommand,
  type UpdateCommandInput,
} from '@aws-sdk/lib-dynamodb'
import type {
  AuditEntry,
  AuditFilter,
  AuditStore,
  FilesStore,
  OutboxDeadLetter,
  OutboxEntry,
  OutboxStore,
} from 'temenos'
import { commit, MAX_WRITES, type Send, Writes } from './buffer'
import { conditionFailed } from './classify'
import { INDEX_1, INDEX_2, type Keys } from './table'

type Item = Keys & Record<string, unknown>

/** The requests the stores make, on the plugin's own table. */
function requests(send: Send, TableName: string) {
  /** `false` when the condition was not met: someone else was first, or the item is gone. */
  const unless = async (work: Promise<unknown>) =>
    work.then(
      () => true,
      (error: unknown) => {
        if (conditionFailed(error)) return false
        throw error
      },
    )
  const update = (
    Key: { pk: string; sk: string },
    input: Omit<UpdateCommandInput, 'TableName' | 'Key'>,
  ) => send(new UpdateCommand({ TableName, Key, ...input })) as Promise<{ Attributes?: Item }>
  return {
    unless,
    update,
    put: (item: Item, condition?: string) =>
      send(new PutCommand({ TableName, Item: item, ConditionExpression: condition })),
    remove: (Key: { pk: string; sk: string }, input: object = {}) =>
      send(new DeleteCommand({ TableName, Key, ...input })),
    /** The items of a query, page after page, for as long as they are asked for. */
    async *query(input: Omit<QueryCommandInput, 'TableName'>): AsyncGenerator<Item[]> {
      let from: Record<string, unknown> | undefined
      do {
        const page = (await send(
          new QueryCommand({ TableName, ...input, ExclusiveStartKey: from }),
        )) as { Items?: Item[]; LastEvaluatedKey?: Record<string, unknown> }
        yield page.Items ?? []
        from = page.LastEvaluatedKey
      } while (from)
    },
    async count(input: Omit<QueryCommandInput, 'TableName'>): Promise<number> {
      let total = 0
      let from: Record<string, unknown> | undefined
      do {
        const page = (await send(
          new QueryCommand({ TableName, ...input, Select: 'COUNT', ExclusiveStartKey: from }),
        )) as { Count?: number; LastEvaluatedKey?: Record<string, unknown> }
        total += page.Count ?? 0
        from = page.LastEvaluatedKey
      } while (from)
      return total
    },
  }
}

/** Runs `work` for every item, a few at a time. */
async function each<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < items.length; i += 25)
    results.push(...(await Promise.all(items.slice(i, i + 25).map(work))))
  return results
}

const now = () => new Date().toISOString()

const eventKey = (id: string) => ({ pk: `event#${id}`, sk: 'event' })
const PENDING = 'events#pending'
const DELIVERED = 'events#delivered'
const FAILED = 'events#failed'

const eventOf = (item: Item): OutboxEntry => ({
  id: item.id as string,
  name: item.name as string,
  payload: JSON.parse(item.payload as string),
  requestId: item.requestId as string | null,
  userId: item.userId as string | null,
  tenantId: (item.tenantId as string | null | undefined) ?? null,
  attempts: item.attempts as number,
  done: JSON.parse(item.done as string) as string[],
})

/**
 * The store `emit()` uses. An event stands in the first index under what it is waiting for, sorted by
 * time: when it is next due, when it was delivered, or when it was given up on. Leasing one moves its
 * due time to the end of the lease, on condition that nobody else moved it first.
 */
export function outboxStore(send: Send, table: string): OutboxStore {
  const { put, update, remove, query, count, unless } = requests(send, table)
  const inState = (state: string) => ({
    IndexName: INDEX_1,
    KeyConditionExpression: 'pk1 = :state',
    ExpressionAttributeValues: { ':state': state } as Record<string, unknown>,
  })
  const before = (state: string, at: string) => ({
    IndexName: INDEX_1,
    KeyConditionExpression: 'pk1 = :state and sk1 <= :at',
    ExpressionAttributeValues: { ':state': state, ':at': at },
  })
  const move = async (
    id: string,
    state: string,
    at: string,
    more: { done?: readonly string[]; error?: string | null } = {},
  ) => {
    await unless(
      update(eventKey(id), {
        UpdateExpression: `set pk1 = :state, sk1 = :at, lastError = :error${more.done ? ', done = :done' : ''}`,
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeValues: {
          ':state': state,
          ':at': at,
          ':error': more.error ?? null,
          ...(more.done && { ':done': JSON.stringify(more.done) }),
        },
      }),
    )
  }
  return {
    async write(tx, entry) {
      const item: Item = {
        ...eventKey(entry.id),
        pk1: PENDING,
        sk1: now(),
        id: entry.id,
        name: entry.name,
        payload: JSON.stringify(entry.payload ?? null),
        requestId: entry.requestId,
        userId: entry.userId,
        tenantId: entry.tenantId ?? null,
        attempts: 0,
        done: '[]',
        lastError: null,
        createdAt: now(),
      }
      if (tx instanceof Writes) tx.items.push({ Put: { TableName: table, Item: item } })
      else await put(item)
    },
    async claim({ names, limit, leaseMs, ids }) {
      if (names.length === 0) return []
      const wanted = new Set(names)
      const lease = async (id: string, seen?: string): Promise<OutboxEntry | undefined> => {
        const at = now()
        try {
          const { Attributes } = await update(eventKey(id), {
            UpdateExpression: 'set sk1 = :until, attempts = attempts + :one',
            ConditionExpression: `pk1 = :pending and ${seen ? 'sk1 = :at' : 'sk1 <= :at'}`,
            ExpressionAttributeValues: {
              ':until': new Date(Date.now() + leaseMs).toISOString(),
              ':one': 1,
              ':pending': PENDING,
              ':at': seen ?? at,
            },
            ReturnValues: 'ALL_NEW',
          })
          return Attributes && eventOf(Attributes)
        } catch (error) {
          if (conditionFailed(error)) return undefined
          throw error
        }
      }
      const found: OutboxEntry[] = []
      const take = async (items: { id: string; at?: string }[]) => {
        const leased = await each(items.slice(0, limit - found.length), (i) => lease(i.id, i.at))
        found.push(...leased.filter((entry) => entry !== undefined))
      }
      if (ids) {
        // just written by this instance, so no need to wait for the index; only the name is unknown
        const known = await each(ids, async (id) => {
          for await (const [item] of query({
            KeyConditionExpression: 'pk = :pk',
            ExpressionAttributeValues: { ':pk': eventKey(id).pk },
            ConsistentRead: true,
          }))
            return item && wanted.has(item.name as string) ? { id } : undefined
          return undefined
        })
        await take(known.filter((item) => item !== undefined))
        return found
      }
      for await (const page of query({ ...before(PENDING, now()), Limit: Math.max(limit, 25) })) {
        await take(
          page
            .filter((item) => wanted.has(item.name as string))
            .map((item) => ({ id: item.id as string, at: item.sk1 as string })),
        )
        if (found.length >= limit) break
      }
      return found
    },
    complete: (id) => move(id, DELIVERED, now()),
    retry: (id, { done, error, retryAt }) =>
      move(id, PENDING, retryAt.toISOString(), { done, error }),
    fail: (id, { done, error }) => move(id, FAILED, now(), { done, error }),
    deadLetters: {
      async list({ limit }) {
        const found: OutboxDeadLetter[] = []
        for await (const page of query({
          ...inState(FAILED),
          ScanIndexForward: false,
          Limit: limit,
        })) {
          for (const item of page)
            found.push({
              ...eventOf(item),
              error: String(item.lastError ?? ''),
              failedAt: new Date(item.sk1 as string),
            })
          if (found.length >= limit) break
        }
        return found.slice(0, limit)
      },
      count: () => count(inState(FAILED)),
      retry: (id) =>
        unless(
          update(eventKey(id), {
            UpdateExpression: 'set pk1 = :pending, sk1 = :now, attempts = :none',
            ConditionExpression: 'pk1 = :failed',
            ExpressionAttributeValues: {
              ':pending': PENDING,
              ':failed': FAILED,
              ':now': now(),
              ':none': 0,
            },
          }),
        ),
      discard: (id) =>
        unless(
          remove(eventKey(id), {
            ConditionExpression: 'pk1 = :failed',
            ExpressionAttributeValues: { ':failed': FAILED },
          }),
        ),
    },
    async prune({ olderThan, limit }) {
      const old: Item[] = []
      for await (const page of query({
        ...before(DELIVERED, olderThan.toISOString()),
        Limit: limit,
      })) {
        old.push(...page)
        if (old.length >= limit) break
      }
      const gone = await each(old.slice(0, limit), (item) =>
        unless(
          remove(eventKey(item.id as string), {
            ConditionExpression: 'pk1 = :delivered',
            ExpressionAttributeValues: { ':delivered': DELIVERED },
          }),
        ),
      )
      return gone.filter(Boolean).length
    },
  }
}

const fileKey = (key: string) => ({ pk: `file#${key}`, sk: 'file' })
const UNKEPT = 'files#pending'

/** The store `storage` uses. A file nobody kept yet stands in the first index, by age. */
export function filesStore(send: Send, table: string): FilesStore {
  const { put, update, remove, query, unless } = requests(send, table)
  return {
    async record({ key, owner, ...file }) {
      const item = {
        ...fileKey(key),
        pk1: UNKEPT,
        sk1: now(),
        key,
        ...file,
        ownerType: owner?.type ?? null,
        ownerId: owner?.id ?? null,
        createdAt: now(),
      }
      await unless(put(item, 'attribute_not_exists(pk)'))
    },
    async confirm(keys) {
      await each(keys, (key) =>
        unless(
          update(fileKey(key), {
            UpdateExpression: 'set confirmedAt = :now remove pk1, sk1',
            ConditionExpression: 'attribute_exists(pk1)',
            ExpressionAttributeValues: { ':now': now() },
          }),
        ),
      )
    },
    async remove(key) {
      await remove(fileKey(key))
    },
    async pending({ olderThan, limit }) {
      const keys: string[] = []
      for await (const page of query({
        IndexName: INDEX_1,
        KeyConditionExpression: 'pk1 = :state and sk1 < :at',
        ExpressionAttributeValues: { ':state': UNKEPT, ':at': olderThan.toISOString() },
        Limit: limit,
      })) {
        keys.push(...page.map((item) => item.key as string))
        if (keys.length >= limit) break
      }
      return keys.slice(0, limit)
    },
  }
}

const logOf = (tenantId: string | null) =>
  tenantId === null ? 'audit' : `audit#tenant#${tenantId}`
const EVERYONE = 'audit#all'
const aboutOf = (type: string, id: string) => `audit#about#${JSON.stringify([type, id])}`

const auditItem = (entry: AuditEntry): Item => ({
  pk: logOf(entry.tenantId),
  sk: entry.id,
  pk1: EVERYONE,
  sk1: entry.id,
  ...(entry.target && { pk2: aboutOf(entry.target.type, entry.target.id), sk2: entry.id }),
  id: entry.id,
  action: entry.action,
  actorId: entry.actorId,
  apiKeyId: entry.apiKeyId,
  targetType: entry.target?.type ?? null,
  targetId: entry.target?.id ?? null,
  changes: entry.changes && JSON.stringify(entry.changes),
  meta: entry.meta && JSON.stringify(entry.meta),
  requestId: entry.requestId,
  ip: entry.ip,
  tenantId: entry.tenantId,
  createdAt: entry.createdAt.toISOString(),
})
const auditEntry = (item: Item): AuditEntry => {
  const text = (key: string) => (item[key] as string | null) ?? null
  const json = (key: string) => (item[key] ? JSON.parse(item[key] as string) : null)
  const type = text('targetType')
  return {
    id: item.id as string,
    action: item.action as string,
    actorId: text('actorId'),
    apiKeyId: text('apiKeyId'),
    target: type === null ? null : { type, id: item.targetId as string },
    changes: json('changes'),
    meta: json('meta'),
    requestId: text('requestId'),
    ip: text('ip'),
    tenantId: text('tenantId'),
    createdAt: new Date(item.createdAt as string),
  }
}

/** A filter as DynamoDB takes it, and as a function for the entries still waiting in a transaction. */
function auditConditions(filter: AuditFilter) {
  const equal = ['targetType', 'targetId', 'actorId', 'action', 'requestId', 'tenantId'] as const
  const values: Record<string, unknown> = {}
  const parts: string[] = []
  for (const field of equal)
    if (filter[field] !== undefined) {
      values[`:${field}`] = filter[field]
      parts.push(`${field === 'action' ? '#action' : field} = :${field}`)
    }
  const from = filter.from?.toISOString()
  const to = filter.to?.toISOString()
  if (from) {
    values[':from'] = from
    parts.push('createdAt >= :from')
  }
  if (to) {
    values[':to'] = to
    parts.push('createdAt <= :to')
  }
  return {
    values,
    expression: parts.length > 0 ? parts.join(' and ') : undefined,
    names: filter.action === undefined ? undefined : { '#action': 'action' },
    matches: (item: Item) =>
      equal.every((field) => filter[field] === undefined || item[field] === filter[field]) &&
      (!from || (item.createdAt as string) >= from) &&
      (!to || (item.createdAt as string) <= to) &&
      (!filter.beforeId || (item.id as string) < filter.beforeId),
  }
}

/**
 * The store `audit` uses. An entry is found by its tenant (the table), by what it is about (the second
 * index), or among all (the first); the other conditions are checked on what that gives.
 */
export function auditStore(send: Send, table: string): AuditStore {
  const { query, remove } = requests(send, table)
  const waiting = (tx: unknown): Item[] =>
    tx instanceof Writes
      ? tx.items
          .map(({ Put }) => Put)
          .filter((put) => put?.TableName === table && put.Item?.pk1 === EVERYONE)
          .map((put) => put?.Item as Item)
      : []
  return {
    async write(tx, entries) {
      const items = entries.map((entry) => ({ Put: { TableName: table, Item: auditItem(entry) } }))
      if (tx instanceof Writes) {
        tx.items.push(...items)
        return
      }
      for (let i = 0; i < items.length; i += MAX_WRITES) {
        const part = new Writes()
        part.items.push(...items.slice(i, i + MAX_WRITES))
        await commit(send, part)
      }
    },
    async list(tx, filter, limit) {
      const { values, expression, names, matches } = auditConditions(filter)
      const [IndexName, pk, sk, log] =
        filter.targetType !== undefined && filter.targetId !== undefined
          ? [INDEX_2, 'pk2', 'sk2', aboutOf(filter.targetType, filter.targetId)]
          : filter.tenantId !== undefined
            ? [undefined, 'pk', 'sk', logOf(filter.tenantId)]
            : [INDEX_1, 'pk1', 'sk1', EVERYONE]
      const found = waiting(tx).filter(matches)
      const enough = limit + found.length
      for await (const page of query({
        IndexName,
        KeyConditionExpression: `${pk} = :log${filter.beforeId ? ` and ${sk} < :before` : ''}`,
        FilterExpression: expression,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: {
          ...values,
          ':log': log,
          ...(filter.beforeId && { ':before': filter.beforeId }),
        },
        ScanIndexForward: false,
        // with a filter a page holds fewer than it read, so let it read as much as fits
        ...(!expression && { Limit: limit }),
      })) {
        found.push(...page)
        if (found.length >= enough) break
      }
      return found
        .sort((a, b) => ((a.id as string) < (b.id as string) ? 1 : -1))
        .slice(0, limit)
        .map(auditEntry)
    },
    async deleteBefore(_tx, date, { tenantId }) {
      let deleted = 0
      const whose =
        tenantId === undefined
          ? { IndexName: INDEX_1, KeyConditionExpression: 'pk1 = :log' }
          : { KeyConditionExpression: 'pk = :log' }
      for await (const page of query({
        ...whose,
        FilterExpression: 'createdAt < :date',
        ExpressionAttributeValues: {
          ':log': tenantId === undefined ? EVERYONE : logOf(tenantId),
          ':date': date.toISOString(),
        },
      })) {
        await each(page, ({ pk, sk }) => remove({ pk, sk }))
        deleted += page.length
      }
      return deleted
    },
  }
}

const LEASE_MS = 30_000

/**
 * The cron lock: an item with an end time, moved on while `work` runs. When the instance dies, the next
 * one can take it after half a minute.
 */
export function lock(send: Send, table: string) {
  const { update, remove, unless } = requests(send, table)
  return async (key: string, work: () => Promise<void>): Promise<boolean> => {
    const Key = { pk: `lock#${key}`, sk: 'lock' }
    const owner = crypto.randomUUID()
    const taken = await unless(
      send(
        new PutCommand({
          TableName: table,
          Item: { ...Key, owner, until: Date.now() + LEASE_MS },
          ConditionExpression: 'attribute_not_exists(pk) or #until < :now',
          ExpressionAttributeNames: { '#until': 'until' },
          ExpressionAttributeValues: { ':now': Date.now() },
        }),
      ),
    )
    if (!taken) return false
    const mine = {
      ConditionExpression: '#owner = :owner',
      ExpressionAttributeNames: { '#owner': 'owner' },
      ExpressionAttributeValues: { ':owner': owner },
    }
    const renewal = setInterval(() => {
      update(Key, {
        ...mine,
        UpdateExpression: 'set #until = :until',
        ExpressionAttributeNames: { '#owner': 'owner', '#until': 'until' },
        ExpressionAttributeValues: { ':owner': owner, ':until': Date.now() + LEASE_MS },
      }).catch(() => {}) // the next one tries again, well before the end
    }, LEASE_MS / 3)
    try {
      await work()
      return true
    } finally {
      clearInterval(renewal)
      // not released: it ends by itself, and `work` did run
      await remove(Key, mine).catch(() => {})
    }
  }
}
