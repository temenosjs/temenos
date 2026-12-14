---
'@temenosjs/prisma': minor
'temenos': minor
---

New `@temenosjs/prisma`: a Prisma 7 client as the app's database (transactions with savepoints, `/ready`, `409 DUPLICATE` and `409 REFERENCE_ERROR` from Prisma's error codes, outbox, files table, cron lock; Postgres). `tmn add prisma` sets it up, `tmn db generate|migrate|studio` run `prisma migrate`, and `tmn gen resource` and `tmn db seed` say they are Drizzle only.
