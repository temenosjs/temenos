import {
  and,
  asc,
  type Column,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  type SQL,
  sql,
  type Table,
} from 'drizzle-orm'
import type { AuditChange, AuditEntry, AuditFilter, AuditStore } from 'temenos'
import { isPostgres } from './dialect'

type Row = Record<string, unknown>

/** The audit table of any dialect: the same property names everywhere. */
type AnyAuditTable = Table &
  Record<
    | 'id'
    | 'action'
    | 'actorId'
    | 'targetType'
    | 'targetId'
    | 'requestId'
    | 'tenantId'
    | 'createdAt',
    Column
  >

interface Ordered extends PromiseLike<Row[]> {
  where(condition: SQL | undefined): Ordered
  orderBy(...order: SQL[]): Ordered
  limit(count: number): Ordered
}

interface Client {
  select(fields?: Row): { from(table: Table): Ordered }
  insert(table: Table): { values(rows: Row[]): PromiseLike<unknown> }
  delete(table: Table): { where(condition: SQL | undefined): PromiseLike<unknown> }
}

/** Rows per statement: far below every database's limit on parameters. */
const BATCH = 500

const parse = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

const tenantIs = (table: AnyAuditTable, filter: { tenantId?: string | null }) =>
  filter.tenantId === undefined
    ? undefined
    : filter.tenantId === null
      ? isNull(table.tenantId)
      : eq(table.tenantId, filter.tenantId)

/** The store `audit` uses, for every dialect: Drizzle's own builders on the audit table. */
export function auditStore(db: unknown, auditTable: Table): AuditStore {
  const table = auditTable as AnyAuditTable
  const on = (tx: unknown) => (tx ?? db) as Client
  // some Postgres drivers encode a jsonb parameter a second time; going through text does not
  const json = (value: unknown) =>
    value !== null && isPostgres(table) ? sql`${JSON.stringify(value)}::text::jsonb` : value
  return {
    async write(tx, entries) {
      for (let i = 0; i < entries.length; i += BATCH) {
        await on(tx)
          .insert(table)
          .values(
            entries.slice(i, i + BATCH).map(({ target, changes, meta, ...entry }) => ({
              ...entry,
              targetType: target?.type ?? null,
              targetId: target?.id ?? null,
              changes: json(changes),
              meta: json(meta),
            })),
          )
      }
    },
    async list(tx, filter: AuditFilter, limit) {
      const equal = (['targetType', 'targetId', 'actorId', 'action', 'requestId'] as const).map(
        (key) => (filter[key] === undefined ? undefined : eq(table[key], filter[key])),
      )
      const rows = await on(tx)
        .select()
        .from(table)
        .where(
          and(
            tenantIs(table, filter),
            ...equal,
            filter.from && gte(table.createdAt, filter.from),
            filter.to && lte(table.createdAt, filter.to),
            filter.beforeId === undefined ? undefined : lt(table.id, filter.beforeId),
          ),
        )
        .orderBy(desc(table.id))
        .limit(limit)
      return rows.map((row): AuditEntry => {
        const text = (key: string) => (row[key] as string | null) ?? null
        return {
          id: String(row.id),
          action: String(row.action),
          actorId: text('actorId'),
          apiKeyId: text('apiKeyId'),
          target:
            row.targetType == null
              ? null
              : { type: String(row.targetType), id: String(row.targetId) },
          changes: parse(row.changes ?? null) as Record<string, AuditChange> | null,
          meta: parse(row.meta ?? null) as Record<string, unknown> | null,
          requestId: text('requestId'),
          ip: text('ip'),
          tenantId: text('tenantId'),
          createdAt: row.createdAt as Date,
        }
      })
    },
    async deleteBefore(tx, date, filter) {
      const old = and(lt(table.createdAt, date), tenantIs(table, filter))
      let deleted = 0
      // a batch at a time, so a large clean-up never holds one long lock
      for (;;) {
        const rows = await on(tx)
          .select({ id: table.id })
          .from(table)
          .where(old)
          .orderBy(asc(table.createdAt))
          .limit(BATCH)
        if (rows.length === 0) return deleted
        await on(tx)
          .delete(table)
          .where(
            inArray(
              table.id,
              rows.map((row) => row.id),
            ),
          )
        deleted += rows.length
        if (rows.length < BATCH) return deleted
      }
    },
  }
}
