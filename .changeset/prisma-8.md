---
'temenos': minor
'@temenosjs/prisma': minor
'@temenosjs/better-auth': minor
---

Prisma 8 (ADR-192). `@temenosjs/prisma` takes a client of Prisma 8 as well as 7: `prisma(db, { pool })`, with transactions, clear errors, the outbox, the files table, the audit log and the cron lock. Apps on Prisma 7 change nothing.

`@temenosjs/better-auth/prisma` is new: `prismaAdapter(db)` stores Better Auth's users and sessions through Prisma 8, for which Better Auth has no adapter yet. What Better Auth writes joins `transaction()`.

`tmn add prisma` now sets an app up with Prisma 8. `tmn db generate`, `tmn db migrate`, `tmn db studio` and `tmn add better-auth` look at `prisma.config.ts` and work on both versions.
