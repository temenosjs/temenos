# @temenosjs/kysely

Connects a [Kysely](https://kysely.dev) instance to a Temenos app. It implements the `Database` contract,
so `transaction()` knows which database to use.

## Install

```bash
tmn add kysely
```

or by hand: `bun add @temenosjs/kysely kysely pg` and `bun add -d @types/pg`.

## What it adds

| | |
|---|---|
| Contract | `Database` (client, transactions with savepoints, `ping`, constraint errors, cron lock, outbox, files, audit log) |
| Errors | unique → `409 DUPLICATE`, foreign key → `409 REFERENCE_ERROR`, not-null/check → `400` |
| Not included | `resource()`, column helpers, `paginate()`, migrations and seeds |
| Database | Postgres |

```ts
export const db = database(new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }))
export const app = createApp().use(kysely(db)).use(loanRoutes)
```

See the [database guide](https://temenosjs.github.io/temenos/guides/database).
