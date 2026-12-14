import { sql } from 'drizzle-orm'
import { pgPolicy, text } from 'drizzle-orm/pg-core'

/** The Postgres setting that holds the tenant of the open transaction. */
export const TENANT_SETTING = 'app.tenant_id'

/**
 * The tenant of the open transaction, or null when there is none. After a transaction that set the
 * tenant, Postgres keeps the setting on that connection as '' rather than unset, so '' is read as no
 * tenant too: a pooled connection never lets a request without a tenant through as tenant ''.
 */
function currentTenant(setting: string) {
  return sql`nullif(current_setting(${sql.raw(`'${assertSetting(setting)}'`)}, true), '')`
}

function assertSetting(setting: string): string {
  if (!/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(setting)) {
    throw new Error(`"${setting}" is not a setting name like app.tenant_id (lowercase, one dot)`)
  }
  return setting
}

/**
 * The column that says which tenant owns a row. Inserts fill it from the open transaction's tenant, so
 * your code never writes it; a row cannot be inserted outside a tenant's transaction. Pair it with
 * `tenantPolicy()` so Postgres hides other tenants' rows.
 *
 * @example
 * export const loans = pgTable(
 *   'loans',
 *   { id: serial('id').primaryKey(), tenantId: tenantId(), bookId: integer('book_id').notNull() },
 *   () => [tenantPolicy()],
 * ).enableRLS()
 */
export function tenantId(setting: string = TENANT_SETTING) {
  return text('tenant_id').notNull().default(currentTenant(setting))
}

/**
 * The row-level security policy that makes a table tenant-private: a row is visible and writable only
 * when its `tenant_id` is the tenant of the open transaction (`drizzle(db, { tenant: { rls: true } })`
 * sets it). Outside a tenant's transaction no row matches, so a forgotten `transaction()` shows nothing
 * instead of everything. Add `.enableRLS()` to the table; connect the app as a role that does not own
 * the tables (an owner and a superuser skip row-level security).
 */
export function tenantPolicy(options: { name?: string; setting?: string } = {}) {
  const matches = sql`tenant_id = ${currentTenant(options.setting ?? TENANT_SETTING)}`
  return pgPolicy(options.name ?? 'tenant_isolation', {
    as: 'permissive',
    for: 'all',
    using: matches,
    withCheck: matches,
  })
}
