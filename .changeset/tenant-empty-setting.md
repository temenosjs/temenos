---
"@temenosjs/drizzle": patch
---

Row-level security now fails closed on a reused pooled connection too. After a tenant's transaction, Postgres leaves `app.tenant_id` as `''` on that connection, and a request without a tenant could insert and read rows as tenant `''`. `tenantId()` and `tenantPolicy()` now treat `''` as no tenant. Run `tmn db generate` to get a migration with the new column default and policy.
