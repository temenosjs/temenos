# @temenosjs/drizzle

Connects a [Drizzle ORM](https://orm.drizzle.team) database to a Temenos app. It implements the
`Database` contract, so `transaction()` knows which database to use.

## Install

```bash
bun add @temenosjs/drizzle drizzle-orm
```

## What it adds

| | |
|---|---|
| Contract | `Database` (client, transactions with savepoints, `ping`, constraint errors) |
| Errors | unique → `409 DUPLICATE`, foreign key → `409 REFERENCE_ERROR`, not-null/check → `400` (Postgres) |
| Routes, tables, env, events | none |

## Other databases

`@temenosjs/drizzle/mysql` (and `/mysql/columns`) is the same plugin for MySQL 8+ and MariaDB 10.6+:
`drizzle`, `outboxTable`, `inboxTable`, `sagaTable`, `filesTable`, `auditTable`, `notificationTables`, the column helpers, and the same `resource()`, `paginate()`
and test helpers. See the [database guide](https://temenosjs.github.io/temenos/guides/database).

`@temenosjs/drizzle/sqlite` (and `/sqlite/columns`) does the same for SQLite: `bun:sqlite` and libsql / Turso.
It has no cron lock (one instance, or a queue plugin).

## Options

`drizzle(db, options)` takes your `db`, the Drizzle client wrapped with `database()` from `temenos`,
and the tables the framework keeps its own rows in, each made by a function of this package:

| Option | Table | What it is for |
|---|---|---|
| `outbox` | `outboxTable()` | events stored with your data, delivered after the commit |
| `inbox` | `inboxTable()` | messages from a broker handled once ([microservices](https://temenosjs.github.io/temenos/guides/microservices)) |
| `sagas` | `sagaTable()` | saga state, so a saga resumes after a crash ([sagas](https://temenosjs.github.io/temenos/guides/microservices#sagas)) |
| `audit` | `auditTable()` | who changed what, when and from where ([audit log](https://temenosjs.github.io/temenos/guides/audit-log)) |
| `files` | `filesTable()` | metadata of stored files |
| `notifications` | `notificationTables()` (three tables; pass your whole schema) | what people were sent, their settings and push devices ([notifications](https://temenosjs.github.io/temenos/guides/notifications)) |

## Usage

```ts
// src/database/db.ts
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

export const db = database(drizzleClient({ client: new SQL(env.DATABASE_URL), schema }))

// src/app.ts
import { drizzle } from '@temenosjs/drizzle'
import { createApp } from 'temenos'
import { db } from './database/db'

export const app = createApp().use(drizzle(db)).use(loanRoutes)

// any service
await transaction(async () => {
  await db.update(books).set({ available: false }).where(eq(books.id, bookId))
  await db.insert(loans).values({ memberId, bookId })
})
```

A `transaction()` inside another one is a savepoint. See the [database guide](https://temenosjs.github.io/temenos/guides/database) for the full behavior.

Pass `schema` to Drizzle's `drizzle({ client, schema })` so constraint errors name your schema's
fields (`memberId`) instead of columns (`member_id`). See the [errors guide](https://temenosjs.github.io/temenos/guides/errors).

## Testing

Tests run against a real Postgres (`docker compose up -d postgres`).

## Failure behavior

When the database is down, queries and `transaction()` reject with the driver's error. `ping()` rejects
too (the readiness check, coming with `/ready`, will use it).
