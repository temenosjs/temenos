---
"temenos": minor
"@temenosjs/drizzle": minor
---

Audit log: who changed what, when and from where, saved in the same transaction as the change (ADR-158). Add `auditTable()` to the schema and pass it to `drizzle(db, { audit: auditLog })` (Postgres, MySQL, SQLite). Then `resource(books, { audit: true })` records every create, update and delete; `insertAudited`, `updateAudited` and `deleteAudited` do it for writes in your own services (`updateVersioned(…, { audit: true })` in a table with `version()`); and `audit.record('loan.returned', { target, before, after, meta })` from `temenos` records a business action. The user, API key, tenant, request id and client address are filled in. `encrypted()` columns and every field hidden in the logs are stored as `[REDACTED]`. `audit.list()` reads the history a page at a time within the current tenant, and `audit.deleteBefore()` trims it. Database plugins can offer the same through `DatabaseProvider.audit`, checked by `auditStoreContract`.
