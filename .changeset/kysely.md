---
'@temenosjs/kysely': minor
'temenos': minor
---

New `@temenosjs/kysely`: a Kysely instance as the app's database (transactions with savepoints, `/ready`, `409 DUPLICATE` and `409 REFERENCE_ERROR` from Postgres errors, outbox, files table, cron lock; Postgres). `tmn add kysely` sets it up; `tmn db` and `tmn gen resource` say they do not apply.
