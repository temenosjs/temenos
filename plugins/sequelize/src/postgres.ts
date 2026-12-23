// What an ORM plugin on Postgres needs that is the same for all of them: constraint errors, timeouts,
// the outbox, files and audit tables, the cron lock and the pool's figures. The plugins for TypeORM,
// MikroORM and Sequelize each carry this file, word for word (test/orm-postgres.test.ts in
// packages/temenos checks that), so none of them depends on another package.
import {
  type AuditEntry,
  type AuditStore,
  type DatabasePool,
  type DatabaseViolation,
  type FileRecord,
  type FilesStore,
  logger,
  type OutboxEntry,
  type OutboxStore,
} from 'temenos'

/**
 * Runs one statement with `$1`-style parameters: in the transaction `tx` when given, else in
 * the one that is open now, else on a connection of its own. `count` is how many rows it changed.
 */
export type Sql = (
  tx: unknown,
  text: string,
  values: unknown[],
) => Promise<{ rows: Record<string, unknown>[]; count: number }>

const statements = (sql: Sql) => ({
  rows: async (tx: unknown, text: string, ...values: unknown[]) =>
    (await sql(tx, text, values)).rows,
  exec: async (tx: unknown, text: string, ...values: unknown[]) =>
    (await sql(tx, text, values)).count,
})

/** A lock of the open transaction, named by `key`: `false` when another one holds it. Never waits. */
export async function lockInTransaction(sql: Sql, tx: unknown, key: string): Promise<boolean> {
  const { rows } = await sql(
    tx,
    'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as locked',
    [key],
  )
  return rows[0]?.locked === true
}

/** The figures of a node-postgres `Pool` for `/metrics`, or `undefined` when `pool` is not one. */
export function poolFigures(pool: unknown): DatabasePool | undefined {
  const p = pool as
    | {
        totalCount?: unknown
        idleCount?: unknown
        waitingCount?: unknown
        options?: { max?: unknown }
      }
    | undefined
  if (typeof p?.totalCount !== 'number') return undefined
  return {
    open: p.totalCount,
    ...(typeof p.idleCount === 'number' && { idle: p.idleCount }),
    ...(typeof p.waitingCount === 'number' && { waiting: p.waitingCount }),
    ...(typeof p.options?.max === 'number' && { max: p.options.max }),
  }
}

/** Postgres SQLSTATE codes of the integrity violations Temenos JS maps (class 23). */
const KINDS: Record<string, DatabaseViolation['kind']> = {
  '23505': 'unique',
  '23503': 'foreign-key',
  '23502': 'not-null',
  '23514': 'check',
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** `Key (member_id, "bookId")=(…) …` → `['member_id', 'bookId']`. The values are dropped. */
function keyColumns(detail: string | undefined): string[] {
  const match = detail?.match(/^Key \((.+?)\)=/)
  if (!match?.[1]) return []
  return match[1].split(/,\s*/).map((column) => column.replace(/^"(.*)"$/, '$1'))
}

/**
 * Maps a Postgres error from `pg` (which puts the SQLSTATE in `code`), or one that wraps it, to a
 * constraint violation, or `undefined` for anything else. Fields are column names; never values.
 */
export function postgresClassifier(error: unknown): DatabaseViolation | undefined {
  try {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
      const e = current as Record<string, unknown>
      const code = [e.code, e.errno].find(
        (v): v is string => typeof v === 'string' && /^[0-9A-Z]{5}$/.test(v),
      )
      const kind = code ? KINDS[code] : undefined
      if (kind) {
        const detail = text(e.detail)
        const constraint = text(e.constraint)
        // Bun puts a number of its own in `column` when pg sets the stack trace again
        const column =
          text(e.column) ?? text(e.message)?.match(/^null value in column "([^"]+)"/)?.[1]
        const fields = kind === 'not-null' ? (column ? [column] : []) : keyColumns(detail)
        const referenced = kind === 'foreign-key' && /is still referenced/.test(detail ?? '')
        return {
          kind,
          ...(constraint !== undefined && { constraint }),
          ...(fields.length > 0 && { fields }),
          ...(referenced && { referenced }),
        }
      }
      current = e.cause ?? e.driverError ?? e.parent
    }
    return undefined
  } catch {
    return undefined
  }
}

/** Postgres SQLSTATEs of a statement stopped for running too long: statement_timeout, lock_timeout. */
const TIMEOUTS = new Set(['57014', '55P03'])

/**
 * The `timeout` of the Database contract (ADR-132): `'statement'` for a statement the server
 * stopped, `'connection'` when node-postgres gave up waiting for a free connection.
 */
export function postgresTimeout(error: unknown): 'statement' | 'connection' | undefined {
  try {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
      const e = current as Record<string, unknown>
      const code = [e.code, e.errno].find((v): v is string => typeof v === 'string')
      if (code && TIMEOUTS.has(code)) return 'statement'
      if (
        typeof e.message === 'string' &&
        /timeout exceeded when trying to connect/.test(e.message)
      )
        return 'connection'
      current = e.cause ?? e.driverError ?? e.parent
    }
    return undefined
  } catch {
    return undefined
  }
}

/** A table name goes into SQL text, so it must be a plain identifier. */
export function quoteTable(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`"${name}" is not a plain table name (letters, digits and underscores)`)
  }
  return `"${name}"`
}

/** Reads a jsonb value whether the driver parsed it or left it as text. */
const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

/**
 * The store `emit()` uses, plain SQL on the outbox table: claims are leased with
 * `FOR UPDATE SKIP LOCKED`. The columns are the ones in the docs.
 */
export function outboxStore(sql: Sql, table: string): OutboxStore {
  const t = quoteTable(table)
  const { rows, exec } = statements(sql)
  const tenants = tenantColumn(table, async (tx) => {
    const found = await rows(
      tx,
      `select 1 as found from information_schema.columns
       where table_name = $1 and column_name = 'tenant_id'
         and table_schema = any(current_schemas(false)) limit 1`,
      table,
    )
    return found.length > 0
  })
  return {
    async write(tx, entry) {
      if (entry.tenantId && (await tenants(tx, true))) {
        await exec(
          tx,
          `insert into ${t} (id, name, payload, request_id, user_id, tenant_id)
           values ($1, $2, $3::text::jsonb, $4, $5, $6)`,
          entry.id,
          entry.name,
          JSON.stringify(entry.payload),
          entry.requestId,
          entry.userId,
          entry.tenantId,
        )
        return
      }
      await exec(
        tx,
        `insert into ${t} (id, name, payload, request_id, user_id)
         values ($1, $2, $3::text::jsonb, $4, $5)`,
        entry.id,
        entry.name,
        JSON.stringify(entry.payload),
        entry.requestId,
        entry.userId,
      )
    },
    async claim({ names, limit, leaseMs, ids }) {
      if (names.length === 0) return []
      const tenant = (await tenants()) ? ', tenant_id' : ''
      const values: unknown[] = [leaseMs / 1000, limit]
      const placeholders = (list: readonly string[]) =>
        list.map((item) => `$${values.push(item)}`).join(', ')
      const nameList = placeholders(names)
      const idFilter = ids?.length ? ` and id in (${placeholders(ids)})` : ''
      const found = await rows(
        undefined,
        `update ${t} set attempts = attempts + 1,
           locked_until = clock_timestamp() + make_interval(secs => $1::double precision)
         where id in (
           select id from ${t}
           where delivered_at is null and failed_at is null
             and name in (${nameList})
             and next_attempt_at <= clock_timestamp()
             and (locked_until is null or locked_until < clock_timestamp())${idFilter}
           order by next_attempt_at, created_at
           limit $2
           for update skip locked
         )
         returning id, name, payload, request_id, user_id, attempts, done${tenant}`,
        ...values,
      )
      return found.map(
        (r): OutboxEntry => ({
          id: String(r.id),
          name: String(r.name),
          payload: json(r.payload),
          requestId: (r.request_id as string | null) ?? null,
          userId: (r.user_id as string | null) ?? null,
          tenantId: (r.tenant_id as string | null | undefined) ?? null,
          attempts: Number(r.attempts),
          done: json(r.done) as string[],
        }),
      )
    },
    async complete(id) {
      await exec(
        undefined,
        `update ${t} set delivered_at = now(), locked_until = null, last_error = null where id = $1`,
        id,
      )
    },
    async retry(id, { done, error, retryAt }) {
      await exec(
        undefined,
        `update ${t} set done = $2::text::jsonb, last_error = $3,
           next_attempt_at = $4::timestamptz, locked_until = null where id = $1`,
        id,
        JSON.stringify(done),
        error,
        retryAt.toISOString(),
      )
    },
    async fail(id, { done, error }) {
      await exec(
        undefined,
        `update ${t} set done = $2::text::jsonb, last_error = $3,
           failed_at = now(), locked_until = null where id = $1`,
        id,
        JSON.stringify(done),
        error,
      )
    },
    deadLetters: {
      async list({ limit }) {
        const tenant = (await tenants()) ? ', tenant_id' : ''
        const found = await rows(
          undefined,
          `select id, name, payload, request_id, user_id, attempts, done, last_error,
             (extract(epoch from failed_at) * 1000)::float8 as failed_ms${tenant}
           from ${t} where failed_at is not null order by failed_at desc, id limit $1`,
          limit,
        )
        return found.map((r) => ({
          id: String(r.id),
          name: String(r.name),
          payload: json(r.payload),
          requestId: (r.request_id as string | null) ?? null,
          userId: (r.user_id as string | null) ?? null,
          tenantId: (r.tenant_id as string | null | undefined) ?? null,
          attempts: Number(r.attempts),
          done: json(r.done) as string[],
          error: String(r.last_error ?? ''),
          failedAt: new Date(Number(r.failed_ms)),
        }))
      },
      async count() {
        const found = await rows(
          undefined,
          `select count(*)::int as n from ${t} where failed_at is not null`,
        )
        return Number(found[0]?.n ?? 0)
      },
      async retry(id) {
        const changed = await exec(
          undefined,
          `update ${t} set failed_at = null, attempts = 0, locked_until = null, next_attempt_at = now()
           where id = $1 and failed_at is not null`,
          id,
        )
        return changed > 0
      },
      async discard(id) {
        const gone = await exec(
          undefined,
          `delete from ${t} where id = $1 and failed_at is not null`,
          id,
        )
        return gone > 0
      },
    },
    async prune({ olderThan, limit }) {
      return exec(
        undefined,
        `with old as (
           select id from ${t} where delivered_at < $1::timestamptz
           limit $2 for update skip locked
         )
         delete from ${t} where id in (select id from old)`,
        olderThan.toISOString(),
        limit,
      )
    },
  }
}

/** The store `storage` uses: plain SQL on the files table. */
export function filesStore(sql: Sql, table: string): FilesStore {
  const t = quoteTable(table)
  const { rows, exec } = statements(sql)
  return {
    async record(file: FileRecord) {
      await exec(
        undefined,
        `insert into ${t} (key, size, content_type, private, pii, owner_type, owner_id)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (key) do nothing`,
        file.key,
        file.size,
        file.contentType,
        file.private,
        file.pii,
        file.owner?.type ?? null,
        file.owner?.id ?? null,
      )
    },
    async confirm(keys) {
      if (keys.length === 0) return
      await exec(
        undefined,
        `update ${t} set confirmed_at = now() where key in (${keys.map((_, i) => `$${i + 1}`).join(', ')}) and confirmed_at is null`,
        ...keys,
      )
    },
    async remove(key) {
      await exec(undefined, `delete from ${t} where key = $1`, key)
    },
    async pending({ olderThan, limit }) {
      const found = await rows(
        undefined,
        `select key from ${t} where confirmed_at is null and created_at < $1::timestamptz
         order by created_at limit $2`,
        olderThan.toISOString(),
        limit,
      )
      return found.map((r) => String(r.key))
    },
  }
}

/** A row of the audit table as an entry. */
const auditEntry = (r: Record<string, unknown>): AuditEntry => {
  const text = (key: string) => (r[key] as string | null) ?? null
  return {
    id: String(r.id),
    action: String(r.action),
    actorId: text('actor_id'),
    apiKeyId: text('api_key_id'),
    target: r.target_type == null ? null : { type: String(r.target_type), id: String(r.target_id) },
    changes: json(r.changes ?? null) as AuditEntry['changes'],
    meta: json(r.meta ?? null) as AuditEntry['meta'],
    requestId: text('request_id'),
    ip: text('ip'),
    tenantId: text('tenant_id'),
    createdAt: new Date(Number(r.created_ms)),
  }
}

/** The entries as one JSON parameter: one statement writes them all or none, however many there are. */
const auditRows = (entries: readonly AuditEntry[]) =>
  JSON.stringify(
    entries.map((e) => ({
      id: e.id,
      action: e.action,
      actor_id: e.actorId,
      api_key_id: e.apiKeyId,
      target_type: e.target?.type ?? null,
      target_id: e.target?.id ?? null,
      changes: e.changes,
      meta: e.meta,
      request_id: e.requestId,
      ip: e.ip,
      tenant_id: e.tenantId,
      created_at: e.createdAt.toISOString(),
    })),
  )

/** Entries deleted per statement, so a large clean-up never holds one long lock. */
const AUDIT_BATCH = 500

/** The store `audit` uses: plain SQL on the audit table. */
export function auditStore(sql: Sql, table: string): AuditStore {
  const t = quoteTable(table)
  const { rows, exec } = statements(sql)
  return {
    async write(tx, entries) {
      if (entries.length === 0) return
      await exec(
        tx,
        `insert into ${t} (id, action, actor_id, api_key_id, target_type, target_id, changes, meta,
           request_id, ip, tenant_id, created_at)
         select id, action, actor_id, api_key_id, target_type, target_id, changes, meta,
           request_id, ip, tenant_id, created_at
         from jsonb_to_recordset($1::text::jsonb) as r(id text, action text, actor_id text,
           api_key_id text, target_type text, target_id text, changes jsonb, meta jsonb,
           request_id text, ip text, tenant_id text, created_at timestamptz)`,
        auditRows(entries),
      )
    },
    async list(tx, filter, limit) {
      const values: unknown[] = []
      const conditions: string[] = []
      const where = (condition: string, value: unknown, type = 'text') => {
        if (value !== undefined) conditions.push(`${condition} $${values.push(value)}::${type}`)
      }
      if (filter.tenantId === null) conditions.push('tenant_id is null')
      else where('tenant_id =', filter.tenantId)
      where('target_type =', filter.targetType)
      where('target_id =', filter.targetId)
      where('actor_id =', filter.actorId)
      where('action =', filter.action)
      where('request_id =', filter.requestId)
      where('created_at >=', filter.from?.toISOString(), 'timestamptz')
      where('created_at <=', filter.to?.toISOString(), 'timestamptz')
      where('id <', filter.beforeId)
      const found = await rows(
        tx,
        `select id, action, actor_id, api_key_id, target_type, target_id, changes, meta, request_id,
           ip, tenant_id, (extract(epoch from created_at) * 1000)::float8 as created_ms
         from ${t} ${conditions.length ? `where ${conditions.join(' and ')}` : ''}
         order by id desc limit $${values.push(limit)}`,
        ...values,
      )
      return found.map(auditEntry)
    },
    async deleteBefore(tx, date, { tenantId }) {
      const tenant =
        tenantId === undefined
          ? ''
          : tenantId === null
            ? 'and tenant_id is null'
            : 'and tenant_id = $3'
      let deleted = 0
      for (;;) {
        const gone = await exec(
          tx,
          `delete from ${t} where id in (
             select id from ${t} where created_at < $1::timestamptz ${tenant}
             order by created_at limit $2)`,
          date.toISOString(),
          AUDIT_BATCH,
          ...(tenantId ? [tenantId] : []),
        )
        deleted += gone
        if (gone < AUDIT_BATCH) return deleted
      }
    },
  }
}

/** Whether the outbox table has the `tenant_id` column (ADR-130), asked once on the caller's connection. */
function tenantColumn(
  table: string,
  ask: (tx?: unknown) => Promise<boolean>,
): (tx?: unknown, dropping?: boolean) => Promise<boolean> {
  let answer: Promise<boolean> | undefined
  let warned = false
  return async (tx, dropping = false) => {
    answer ??= ask(tx).catch((error: unknown) => {
      answer = undefined
      throw error
    })
    const found = await answer
    if (!found && dropping && !warned) {
      warned = true
      logger.warn(
        `the outbox table '${table}' has no tenant_id column, so events are delivered with no tenant. Add it: alter table ${table} add column tenant_id text`,
      )
    }
    return found
  }
}
