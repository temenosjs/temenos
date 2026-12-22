import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { AuditChange } from 'temenos'

/**
 * The table of the audit log (SQLite): who did what, to what, when and from where. Spread it into your schema,
 * generate a migration, and pass it to `drizzle(db, { audit })`. `audit.record()`, `insertAudited()`,
 * `updateAudited()`, `deleteAudited()` and `resource(table, { audit: true })` write to it, in the
 * same transaction as the change.
 *
 * @example
 * // src/database/schema.ts
 * export const auditLog = auditTable()
 *
 * // src/app.ts
 * createApp().use(drizzle(db, { audit: auditLog }))
 */
export function auditTable(name = 'audit_log') {
  return sqliteTable(
    name,
    {
      id: text('id').primaryKey(),
      action: text('action').notNull(),
      /** The user's id. No foreign key: the log outlives the user. */
      actorId: text('actor_id'),
      apiKeyId: text('api_key_id'),
      targetType: text('target_type'),
      targetId: text('target_id'),
      changes: text('changes', { mode: 'json' }).$type<Record<string, AuditChange>>(),
      meta: text('meta', { mode: 'json' }).$type<Record<string, unknown>>(),
      requestId: text('request_id'),
      ip: text('ip'),
      tenantId: text('tenant_id'),
      createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    },
    (table) => [
      index(`${name}_target_idx`).on(table.targetType, table.targetId, table.id),
      index(`${name}_actor_idx`).on(table.actorId, table.id),
      index(`${name}_tenant_idx`).on(table.tenantId, table.id),
      index(`${name}_created_idx`).on(table.createdAt),
    ],
  )
}

/** The audit table's type, whatever its name. */
export type AuditTable = ReturnType<typeof auditTable>
