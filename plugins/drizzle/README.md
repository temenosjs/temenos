# @temenosjs/drizzle

Connects your app to a database with [Drizzle ORM](https://orm.drizzle.team): Postgres, MySQL, MariaDB or SQLite. You write normal Drizzle queries. The plugin adds transactions that span your services, clear errors for the client, ready-made columns, a `resource()` that writes the usual routes for a table, and tests that undo themselves.

## Install

A new app has it already (`bunx temenos new library`). In an app without a database:

```bash
bunx temenos add drizzle
```

This adds the package and Drizzle, writes `src/database/db.ts` and `src/database/schema.ts`, connects the plugin in `src/app.ts` and declares `DATABASE_URL` in `src/config/env.ts`.

## Set it up

1. Run Postgres. On your machine:

   ```bash
   docker run --rm -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17
   ```

2. Put its address in `.env`, and in your host's settings for production:

   ```bash
   DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
   ```

3. Describe your tables:

```ts
// src/database/schema.ts
import { inboxTable, outboxTable } from '@temenosjs/drizzle'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'

export const books = pgTable('books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  isbn: text('isbn').notNull().unique(),
  available: boolean('available').notNull().default(true),
})

export const loans = pgTable('loans', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  bookId: integer('book_id')
    .notNull()
    .references(() => books.id),
})

export const outboxEvents = outboxTable() // events, saved with your data
```

4. Write the migration from them, and run it:

   ```bash
   bunx temenos db generate
   bunx temenos db migrate
   ```

## Usage

Wrap the Drizzle client once with `database()`, and import `db` from here everywhere:

```ts
// src/database/db.ts
import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { database } from 'temenos'
import { env } from '../config/env'
import * as schema from './schema'

const client = new SQL(env.DATABASE_URL, { max: 10, connectionTimeout: 5 })
export const db = database(drizzle({ client, schema }))
```

```ts
// src/app.ts
import { drizzle } from '@temenosjs/drizzle'
import { createApp } from 'temenos'
import { db } from './database/db'
import { outboxEvents } from './database/schema'
import { bookRoutes, loanRoutes } from './modules/loans/loans.service'

export const app = createApp()
  .use(drizzle(db, { outbox: outboxEvents })) // before the modules
  .use(bookRoutes)
  .use(loanRoutes)
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const [book] = await db
        .update(books)
        .set({ available: false })
        .where(and(eq(books.id, bookId), eq(books.available, true)))
        .returning()
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const [loan] = await db.insert(loans).values({ memberId, bookId }).returning()
      if (loan) emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return loan
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Any query through `db` inside takes part, also in other services it calls, so you pass nothing along. A `transaction()` inside another one is a step of its own: when it fails you can catch the error, and the rest goes on.

With an `outbox` table, events are saved with your data. An event is never lost when the app stops at the wrong moment, and never sent when the work was undone.

### Routes for a table in one call

`resource()` makes the list, view, create, update and delete routes of a table, with pages, filters, search and access rules:

```ts
// src/modules/books/book.routes.ts
export const bookRoutes = resource(books, {
  access: {
    list: 'auth',
    view: 'auth',
    create: 'auth',
    update: { owner: 'ownerId' }, // only the member who added the book
    delete: 'admin',
  },
  hide: ['ownerId'],
  filter: ['year', 'available'],
  sort: ['title', 'year'],
  search: ['title', 'author'],
}).post(
  // extend it like any Elysia instance
  '/:id/retire',
  async ({ params }) => bookService.retire(params.id),
  { params: t.Object({ id: t.Numeric() }) },
)
```

See [resource()](https://temenosjs.github.io/temenos/guides/resource) and the [column helpers](https://temenosjs.github.io/temenos/guides/columns) for timestamps, soft delete and versions.

### MySQL, MariaDB and SQLite

Import from another entry point. The functions have the same names:

| Database | Plugin and tables | Columns |
|---|---|---|
| Postgres | `@temenosjs/drizzle` | `@temenosjs/drizzle/columns` |
| MySQL 8+, MariaDB 10.6+ | `@temenosjs/drizzle/mysql` | `@temenosjs/drizzle/mysql/columns` |
| SQLite, libsql (Turso) | `@temenosjs/drizzle/sqlite` | `@temenosjs/drizzle/sqlite/columns` |

SQLite has no lock for crons, so run one instance or add a queue plugin.

## Options

`drizzle(db, options)` takes the wrapped client and the tables Temenos JS keeps its own rows in. Make each with the function named here, and pass it when you use the feature:

| Option | Table | What it is for |
|---|---|---|
| `outbox` | `outboxTable()` | Events saved with your data, sent after the commit |
| `inbox` | `inboxTable()` | Messages from other [services](https://temenosjs.github.io/temenos/guides/microservices), each handled once |
| `sagas` | `sagaTable()` | The progress of [sagas](https://temenosjs.github.io/temenos/guides/microservices#sagas), so they go on after a crash |
| `audit` | `auditTable()` | [Who changed what, and when](https://temenosjs.github.io/temenos/guides/audit-log) |
| `files` | `filesTable()` | The files your app [stored](https://temenosjs.github.io/temenos/guides/storage) |
| `notifications` | `notificationTables()`, which makes three; pass your whole schema | What people were [sent](https://temenosjs.github.io/temenos/guides/notifications), their settings and devices |
| `tenant` | none | [Row-level security](https://temenosjs.github.io/temenos/guides/multi-tenancy) in Postgres, a customer at a time |

The plugin reads no environment variables. `DATABASE_URL` belongs to your `db.ts`.

## When it fails

| What happens | What the client gets |
|---|---|
| A value that must be unique exists already | `409 DUPLICATE`, with the field's name |
| A row that is needed elsewhere, or is not there | `409 REFERENCE_ERROR` |
| A required value is missing, or a check fails | `400` |
| A query is too slow, or no connection is free in time | `503 DATABASE_TIMEOUT` |
| The database is down | `500`, and `/ready` answers `503` |

```json
{
  "statusCode": 409,
  "error": "Conflict",
  "message": "A record with this isbn already exists",
  "code": "DUPLICATE",
  "requestId": "f45ehg7",
  "field": "isbn"
}
```

Give Drizzle your `schema`, as above, so errors name your fields (`memberId`) and not the columns (`member_id`).

| What you see | Why | Fix |
|---|---|---|
| A failed transaction left rows behind | A query used the plain Drizzle client | Import the wrapped `db` everywhere |
| `no Database provider is installed` | The plugin is missing | `.use(drizzle(db))` before the modules |
| `transaction() was called outside a request or job run` | A script called it | Wrap the script in `runWithContext(app, ...)` |

## Testing

The test runs on a real database, in one transaction that is undone at the end, so tests leave nothing behind:

```ts
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(app, { database: 'rollback' }) // undone at the end of the test
  const asha = t.as('asha')
  const book = await asha.books.post({ title: 'Dune', isbn: '9780441013593' })
  const bookId = book.data?.id ?? 0

  expect((await asha.loans.post({ bookId })).status).toBe(201)
  expect((await asha.loans.post({ bookId })).status).toBe(409)
  await t.stop()
})
```

Give `DATABASE_URL` in `.env.test` a database of its own. `defineFactory` and `defineSeed` make rows for tests: see [testing](https://temenosjs.github.io/temenos/guides/testing).

See the [database guide](https://temenosjs.github.io/temenos/guides/database) for pool sizes, read replicas and hosted Postgres.
