import { datetime, index, json, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
import type { AuditChange } from 'temenos'

/**
 * The table of the audit log (MySQL and MariaDB): who did what, to what, when and from where. Spread it into your schema,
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
  return mysqlTable(
    name,
    {
      id: varchar('id', { length: 36 }).primaryKey(),
      action: varchar('action', { length: 200 }).notNull(),
      /** The user's id. No foreign key: the log outlives the user. */
      actorId: varchar('actor_id', { length: 191 }),
      apiKeyId: varchar('api_key_id', { length: 191 }),
      targetType: varchar('target_type', { length: 191 }),
      targetId: varchar('target_id', { length: 255 }),
      changes: json('changes').$type<Record<string, AuditChange>>(),
      meta: json('meta').$type<Record<string, unknown>>(),
      requestId: varchar('request_id', { length: 191 }),
      ip: varchar('ip', { length: 64 }),
      tenantId: varchar('tenant_id', { length: 64 }),
      createdAt: datetime('created_at', { fsp: 3 }).notNull(),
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
