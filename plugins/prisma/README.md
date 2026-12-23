# @temenosjs/prisma

Connects a [Prisma](https://www.prisma.io) client (Prisma 7, with a driver adapter) to a Temenos app. It
implements the `Database` contract, so `transaction()` knows which database to use.

## Install

```bash
tmn add prisma
```

or by hand: `bun add @temenosjs/prisma @prisma/client @prisma/adapter-pg` and `bun add -d prisma`.

## What it adds

| | |
|---|---|
| Contract | `Database` (client, transactions with savepoints, `ping`, constraint errors, cron lock, outbox, files, audit log) |
| Errors | unique → `409 DUPLICATE`, foreign key → `409 REFERENCE_ERROR`, not-null/check → `400` |
| Not included | `resource()`, column helpers, `paginate()`, factories and seeds (those are `@temenosjs/drizzle`) |
| Database | Postgres |

```ts
export const db = database(new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) }))
export const app = createApp().use(prisma(db)).use(loanRoutes)
```

Prisma ends an interactive transaction after 5 seconds; raise it with `prisma(db, { transaction: { timeout } })`.
See the [database guide](https://temenosjs.github.io/temenos/guides/database).
To let people sign in, see [Better Auth with Prisma](https://temenosjs.github.io/temenos/guides/better-auth-databases#prisma).
