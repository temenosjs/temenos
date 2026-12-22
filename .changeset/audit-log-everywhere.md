---
"temenos": minor
"@temenosjs/prisma": minor
"@temenosjs/kysely": minor
"@temenosjs/mongodb": minor
"@temenosjs/better-auth": minor
---

The audit log works with Prisma, Kysely and MongoDB (ADR-166): `prisma(db, { audit: 'audit_log' })`, and the same option on `kysely()` and `mongodb()`. `audit.record()` takes `actorId` for something the logged-in user did not do.

The user dashboard of `@temenosjs/better-auth` records what administrators do in the audit log, if the app has one (ADR-167): changes to users with the old and new role or ban, sessions ended, downloads, and signing in as a user. Names, emails and other personal data are left out.

Fixed: a value that writes itself as JSON, such as a Prisma `Decimal` or a MongoDB `ObjectId`, shows as its text in log lines and audit entries, not as its inner fields.
