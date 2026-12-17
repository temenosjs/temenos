---
"@temenosjs/drizzle": patch
---

A nested `transaction()` of another tenant now applies that tenant for its own length and puts the outer one back after it, so `withTenant()` inside a request and `testApp(app, { database: 'rollback' })` keep row-level security and schema per tenant.
