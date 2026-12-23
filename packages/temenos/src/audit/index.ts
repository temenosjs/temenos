import { currentRequest, currentTenant, currentUser, markWrite } from '../context'
import { activeTransaction, rawClient } from '../database/database'
import { TemenosConfigError } from '../errors/config-error'
import {
  type AuditChange,
  type AuditEntry,
  type AuditFilter,
  type AuditStore,
  type AuditTarget,
  Database,
} from '../plugins/contracts'
import { currentRegistry, getProvider, type Registry } from '../plugins/registry'
import { API_KEY_OF_USER } from '../services/token'

/** What `audit.record()` takes besides the action. */
export interface AuditRecordOptions {
  /** What the action was done to, such as `{ type: 'loan', id: loan.id }`. */
  target?: { type: string; id: string | number | bigint }
  /** The record as it was before. With `after`, only the fields that differ are stored. Leave it out for something new. */
  before?: object | null
  /** The record as it is now. Leave it out for something that was removed. */
  after?: object | null
  /**
   * Fields of `before` and `after` whose values are not stored: the entry says that they changed,
   * not to what. Fields hidden in logs (`password`, `token`, schema fields marked `pii` or
   * `secret`, `logger.redact`) are always hidden here too.
   */
  hide?: readonly string[]
  /** Anything else worth keeping, such as a reason. Stored as JSON, with the same fields hidden. */
  meta?: Record<string, unknown>
  /**
   * The id of whoever did it, when that is not the logged-in user: in a webhook, a script, or a
   * route with a login of its own. Default: `currentUser()`.
   */
  actorId?: string | null
}

/** What `audit.list()` can narrow by. Everything is optional. */
export interface AuditQuery {
  /** The history of one thing (`{ type, id }`), or of everything of a type (`{ type }`). */
  target?: { type: string; id?: string | number | bigint }
  /** Only what this user did. */
  actorId?: string
  /** Only this action, such as `'loan.returned'`. */
  action?: string
  /** Only what this request did (the `requestId` of a log line or an error body). */
  requestId?: string
  /** Entries at or after this time. */
  from?: Date
  /** Entries at or before this time. */
  to?: Date
  /** How many entries to return, 1 to 200. Default 50. */
  limit?: number
  /** The `nextCursor` of the page before this one. */
  cursor?: string
  /** Entries of every tenant, for an operator's own screens. Without it only the current tenant's are returned. */
  allTenants?: boolean
}

/** One page of the audit log, newest entry first. */
export interface AuditPage {
  readonly data: AuditEntry[]
  /** Pass it as `cursor` to get the next (older) page; `null` on the last one. */
  readonly nextCursor: string | null
}

const REDACTED = '[REDACTED]'
const MAX_LIMIT = 200

function storeFor(method: string): { registry: Registry; store: AuditStore; tx: unknown } {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `audit.${method}() was called outside a request or job, so there is no app to find the audit log in. Call it from a route handler, a service called by one, or a job; in a script or test wrap it in runWithContext(app, fn).`,
    )
  }
  const provider = getProvider(registry, Database)
  if (!provider?.audit) {
    throw new TemenosConfigError(
      `audit.${method}() needs a table to keep the audit log in. With Drizzle, add auditTable() from @temenosjs/drizzle to your schema, generate and run a migration, and pass it on: drizzle(db, { audit: auditLog }). With Prisma, Kysely or MongoDB, name the table: prisma(db, { audit: 'audit_log' }). See the audit log guide.`,
    )
  }
  return { registry, store: provider.audit, tx: activeTransaction(rawClient(provider.client)) }
}

const isSet = (value: unknown) => value !== null && value !== undefined

/** A copy of `value` with every field named in `hide` replaced, at any depth. */
function hideFields(value: unknown, hide: readonly string[], depth = 0): unknown {
  if (hide.length === 0 || value === null || typeof value !== 'object' || depth > 8) return value
  if (Array.isArray(value)) return value.map((item) => hideFields(item, hide, depth + 1))
  if (Object.getPrototypeOf(value) !== Object.prototype) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      hide.includes(key) && isSet(inner) ? REDACTED : hideFields(inner, hide, depth + 1),
    ]),
  )
}

/** The changed fields between two records; `undefined` sides are left out. */
function changesOf(
  registry: Registry,
  { before, after, hide = [] }: AuditRecordOptions,
): Record<string, AuditChange> | null {
  if (!before && !after) return null
  const from = (before ?? {}) as Record<string, unknown>
  const to = (after ?? {}) as Record<string, unknown>
  const changes: [string, AuditChange][] = []
  for (const field of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const was = from[field]
    const is = to[field]
    if (before && after) {
      // a partial `after` says nothing about the fields it leaves out
      if (is === undefined || Bun.deepEquals(was, is)) continue
    } else if (!isSet(was) && !isSet(is)) continue
    const hidden = hide.includes(field) || registry.redaction?.hides(field) === true
    const stored = (value: unknown) => {
      if (!isSet(value)) return null
      if (hidden) return REDACTED
      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
        return `[${value.byteLength} bytes]`
      }
      return hideFields(registry.redaction ? registry.redaction.apply(value) : value, hide)
    }
    changes.push([
      field,
      { ...(before ? { from: stored(was) } : {}), ...(after ? { to: stored(is) } : {}) },
    ])
  }
  return Object.fromEntries(changes)
}

function apiKeyId(): string | null {
  const key = (currentUser() as { [API_KEY_OF_USER]?: { id?: unknown } } | null)?.[API_KEY_OF_USER]
  return typeof key?.id === 'string' ? key.id : null
}

function assertAction(action: string): void {
  if (typeof action !== 'string' || !action.trim() || action.length > 200) {
    throw new TemenosConfigError(
      "audit.record() needs the action's name as its first argument, up to 200 characters, such as 'loan.returned'.",
    )
  }
}

function assertDate(date: Date, where: string): Date {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new TypeError(`${where} is not a valid Date`)
  }
  return date
}

/**
 * The tenant part of a filter: one tenant, no tenant (`null`), or every tenant (left out). Only the
 * boolean `true` asks for every tenant: a string from a query (`'false'`, `'1'`) never does.
 */
function tenantFilter(allTenants: unknown, where: string): { tenantId?: string | null } {
  if (allTenants === true) return {}
  if (allTenants !== undefined && allTenants !== false) {
    throw new TemenosConfigError(
      `${where}: \`allTenants\` must be the boolean true or false, got ${typeof allTenants}. It switches the tenant filter off, so set it in your own code and never pass a client's value on.`,
    )
  }
  return { tenantId: currentTenant() }
}

/**
 * The audit log: who did what, to what, when and from where. Needs a table for it:
 * `drizzle(db, { audit: auditTable() })`, or `{ audit: 'audit_log' }` with `prisma()`, `kysely()`
 * and `mongodb()`.
 *
 * The user, API key, tenant, request id and client address are filled in from the request.
 */
export const audit = {
  /**
   * Writes an entry (or, given a list, one entry for each item). Inside `transaction()` it is part
   * of the transaction: it is stored exactly when the change is, and a rollback takes it away.
   * Outside one it is stored at once, which is right for something that changes no data (an
   * export, a refused login).
   *
   * @example
   * await transaction(async () => {
   *   const before = await loanService.get(id)
   *   const [after] = await db.update(loans).set({ returnedAt: new Date() }).where(eq(loans.id, id)).returning()
   *   await audit.record('loan.returned', { target: { type: 'loan', id }, before, after })
   * })
   */
  async record(
    action: string,
    options: AuditRecordOptions | readonly AuditRecordOptions[] = {},
  ): Promise<void> {
    assertAction(action)
    const { registry, store, tx } = storeFor('record')
    const items = (Array.isArray(options) ? options : [options]) as readonly AuditRecordOptions[]
    if (items.length === 0) return
    const request = currentRequest()
    const shared = {
      action,
      actorId: currentUser()?.id ?? null,
      apiKeyId: apiKeyId(),
      requestId: request?.id ?? null,
      ip: request?.ip ?? null,
      tenantId: currentTenant(),
      createdAt: new Date(),
    }
    const entries = items.map((item): AuditEntry => {
      const target: AuditTarget | null = item.target
        ? { type: item.target.type, id: String(item.target.id) }
        : null
      const meta = item.meta
        ? (hideFields(registry.redaction?.apply(item.meta) ?? item.meta, item.hide ?? []) as Record<
            string,
            unknown
          >)
        : null
      // version 7: ids sort by time, which is the order `list` pages in
      return {
        id: Bun.randomUUIDv7(),
        ...shared,
        // someone else did it: the key the logged-in user came with says nothing about them
        ...(item.actorId !== undefined && item.actorId !== shared.actorId
          ? { actorId: item.actorId, apiKeyId: null }
          : {}),
        target,
        changes: changesOf(registry, item),
        meta,
      }
    })
    markWrite()
    await store.write(tx, entries)
  },

  /**
   * Reads the log, newest first, a page at a time. Only the current tenant's entries are returned
   * (without a tenant: the entries that have none), unless `allTenants` is set.
   *
   * @example
   * const history = await audit.list({ target: { type: 'loan', id } })
   */
  async list(query: AuditQuery = {}): Promise<AuditPage> {
    const { store, tx } = storeFor('list')
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(query.limit ?? 50) || 50))
    // a database plugin compares these as they are: an object here would be a query of its own
    for (const [name, value] of [
      ['target.type', query.target?.type],
      ['actorId', query.actorId],
      ['action', query.action],
      ['requestId', query.requestId],
      ['cursor', query.cursor],
    ] as const) {
      if (value !== undefined && typeof value !== 'string') {
        throw new TemenosConfigError(
          `audit.list(): \`${name}\` must be a string, got ${typeof value}. Validate what a client sends before listing by it.`,
        )
      }
    }
    const filter: AuditFilter = {
      ...tenantFilter(query.allTenants, 'audit.list()'),
      ...(query.target
        ? {
            targetType: query.target.type,
            ...(query.target.id !== undefined ? { targetId: String(query.target.id) } : {}),
          }
        : {}),
      ...(query.actorId !== undefined ? { actorId: query.actorId } : {}),
      ...(query.action !== undefined ? { action: query.action } : {}),
      ...(query.requestId !== undefined ? { requestId: query.requestId } : {}),
      ...(query.from ? { from: assertDate(query.from, 'audit.list() `from`') } : {}),
      ...(query.to ? { to: assertDate(query.to, 'audit.list() `to`') } : {}),
      ...(query.cursor ? { beforeId: query.cursor } : {}),
    }
    const rows = await store.list(tx, filter, limit + 1)
    const data = rows.slice(0, limit)
    return { data, nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null }
  },

  /**
   * Deletes entries older than `date` and resolves how many: call it from a cron to keep the log
   * only as long as you must. Like `list` it touches only the current tenant's entries unless
   * `allTenants` is set, which is what a cron (it runs for no tenant) needs in an app with tenants.
   *
   * @example
   * export const trimAuditLog = cron('trim-audit-log', '0 3 * * *', async () => {
   *   await audit.deleteBefore(daysAgo(365), { allTenants: true })
   * })
   */
  async deleteBefore(date: Date, options: { allTenants?: boolean } = {}): Promise<number> {
    const before = assertDate(date, 'The date given to audit.deleteBefore()')
    const { store, tx } = storeFor('deleteBefore')
    markWrite()
    return store.deleteBefore(tx, before, tenantFilter(options.allTenants, 'audit.deleteBefore()'))
  },
}
