---
'temenos': minor
---

`database(primary, { replica })` sends reads (`select`, `selectDistinct`, `$count`, `query`, `selectFrom`) that run outside `transaction()` to a read replica. Once a request has written, or opened a `transaction()`, its later reads use the primary so it sees its own writes; code outside a request uses the primary for everything.
