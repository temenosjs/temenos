/**
 * The database clients of apps that keep each tenant in a schema of its own
 * (`drizzle(db, { tenant: { schema } })`). There the schema keeps tenants apart, so a table needs no
 * tenant column for `resource()` to serve it.
 */
export const schemaPerTenantClients = new WeakSet<object>()
