---
'temenos': minor
'@temenosjs/drizzle': minor
---

Multi-tenancy. `createApp({ tenant })` finds the tenant of each request (`tenantFromHeader`, `tenantFromSubdomain`, `tenantFromUser`, or your own function), and `currentTenant()`, `withTenant()` and `requireTenant()` read and set it. `drizzle(db, { tenant: { rls, schema } })` keeps tenants apart on Postgres: row-level security (with the `tenantId()` column and `tenantPolicy()`) and/or a schema per tenant, applied at the start of each tenant's `transaction()`.
