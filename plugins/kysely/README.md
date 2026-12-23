# @temenosjs/kysely

Connects your app to Postgres with [Kysely](https://kysely.dev), the typed query builder. You write normal Kysely queries. The plugin adds transactions that span your services, clear errors for the client, events that are never lost, and tests that undo themselves.

[`@temenosjs/drizzle`](https://temenosjs.github.io/temenos/reference/plugins/drizzle) does more: `resource()`, migrations, column helpers, factories and MySQL or SQLite. Choose Kysely when you prefer its way of writing queries, or have them already.

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx tmn add kysely
```

This adds the package, Kysely and `pg`, writes `src/database/db.ts` and `src/database/types.ts`, connects the plugin in `src/app.ts` and declares `DATABASE_URL` in `src/config/env.ts`.

## Set it up

1. Run Postgres and put its address in `.env`, and in your host's settings for production:

   ```bash
   DATABASE_URL=postgres://postgres:postgres@localhost:5432/library
   ```

2. Create your tables with SQL or Kysely's `Migrator`. `tmn db` does not apply, because Kysely has no tool for migrations.
3. Describe them to TypeScript:

```ts
// src/database/types.ts
import type { Generated } from 'kysely'

export interface DB {
  books: { id: Generated<number>; title: string; isbn: string; available: Generated<boolean> }
  loans: { id: Generated<number>; member_id: string; book_id: number }
}
```

## Usage

`src/database/db.ts` has the connection. `database()` around the client is what lets queries join a transaction:

```ts
export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  statement_timeout: 30_000,
  idle_in_transaction_session_timeout: 60_000,
  connectionTimeoutMillis: 5_000,
})

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }))
```

```ts
// src/app.ts
export const app = createApp()
  .use(kysely(db, { pool, outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const book = await db
        .updateTable('books')
        .set({ available: false })
        .where('id', '=', bookId)
        .where('available', '=', true)
        .returning('id')
        .executeTakeFirst()
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await db
        .insertInto('loans')
        .values({ member_id: memberId, book_id: bookId })
        .returning('id')
        .executeTakeFirstOrThrow()
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return loan
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Any query through `db` inside takes part, also in other services it calls, so you pass nothing along. A `transaction()` inside another one is a step of its own: when it fails you can catch the error, and the rest goes on.

### Events that are never lost

Create this table and name it in `outbox`, as above. Events are then saved with your data, and sent after the commit:

```sql
create table outbox_events (
  id text primary key, name text not null, payload jsonb not null,
  request_id text, user_id text, tenant_id text,
  created_at timestamptz not null default now(), attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(), locked_until timestamptz,
  delivered_at timestamptz, failed_at timestamptz, last_error text,
  done jsonb not null default '[]'
);
```

## Options

`kysely(db, options)` takes the wrapped client and:

| Option | Default | What it does |
|---|---|---|
| `pool` | none | The `pg` pool, so `/metrics` can show busy, idle and waiting connections |
| `outbox` | none | The table for events |
| `files` | none | The table for the files your app [stored](https://temenosjs.github.io/temenos/guides/storage) |
| `audit` | none | The table for [who changed what](https://temenosjs.github.io/temenos/guides/audit-log#prisma-kysely-and-mongodb) |

The plugin reads no environment variables. `DATABASE_URL` belongs to your `db.ts`.

## When it fails

| What happens | What the client gets |
|---|---|
| A value that must be unique exists already | `409 DUPLICATE`, with the field's name |
| A row that is needed elsewhere, or is not there | `409 REFERENCE_ERROR` |
| A required value is missing, or a check fails | `400` |
| A query is too slow, or no connection is free in time | `503 DATABASE_TIMEOUT` |
| The database is down | `500`, and `/ready` answers `503` |

The error names the column, and never the value.

| What you see | Why | Fix |
|---|---|---|
| A failed transaction left rows behind | A query used the plain Kysely client | Import the wrapped `db` everywhere |
| `no Database provider is installed` | The plugin is missing | `.use(kysely(db))` before the modules |

## Testing

The test runs on a real database, in one transaction that is undone at the end, so tests leave nothing behind:

```ts
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(app, { database: 'rollback' }) // undone at the end of the test
  const send = (path: string, body: unknown) =>
    t.request(path, {
      method: 'POST',
      user: 'asha',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const added = await send('/loans/books', { title: 'Dune', isbn: '1' })
  const { id } = (await added.json()) as { id: number }

  expect((await send('/loans', { bookId: id })).status).toBe(201)
  expect((await send('/loans', { bookId: id })).status).toBe(409)
  await t.stop()
})
```

Give `DATABASE_URL` in `.env.test` a database of its own.

See the [database guide](https://temenosjs.github.io/temenos/guides/database#kysely).
