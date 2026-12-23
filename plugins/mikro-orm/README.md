# @temenosjs/mikro-orm

Connects your app to Postgres with [MikroORM](https://mikro-orm.io). You use your entities and `orm.em` as you know them. The plugin gives every request an entity manager of its own, and adds transactions that span your services, clear errors for the client, events that are never lost, and tests that undo themselves.

For a new app, look at [`@temenosjs/drizzle`](https://temenosjs.github.io/temenos/reference/plugins/drizzle) first. It does more: `resource()`, `tmn db`, column helpers, factories and MySQL or SQLite. Choose MikroORM when you know it, or bring entities from another app.

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx temenos add mikro-orm
```

This adds the package and MikroORM 7, writes `src/database/db.ts`, `src/database/entities.ts` and `mikro-orm.config.ts`, connects the plugin in `src/app.ts` and declares `DATABASE_URL` in `src/config/env.ts`.

## Set it up

1. Run Postgres and put its address in `.env`, and in your host's settings for production:

   ```bash
   DATABASE_URL=postgres://postgres:postgres@localhost:5432/library
   ```

2. Describe your tables:

```ts
// src/database/entities.ts
import { defineEntity, p } from '@mikro-orm/postgresql'

export const Book = defineEntity({
  name: 'Book',
  tableName: 'books',
  properties: {
    id: p.integer().primary(),
    title: p.string(),
    isbn: p.string().unique(),
    available: p.boolean().default(true),
  },
})

export const Loan = defineEntity({
  name: 'Loan',
  tableName: 'loans',
  properties: {
    id: p.integer().primary(),
    memberId: p.string(),
    book: () => p.manyToOne(Book),
  },
})

export const entities = [Book, Loan]
```

3. Let MikroORM write a migration from them, read it, and run it. Run the second command in your deploy step too:

   ```bash
   bun --bun mikro-orm migration:create
   bun --bun mikro-orm migration:up
   ```

`tmn db` does not apply, because MikroORM has these commands of its own.

## Usage

`src/database/db.ts` has the connection. The plugin opens it when the app starts:

```ts
export const config = defineConfig({
  clientUrl: env.DATABASE_URL,
  entities,
  extensions: [Migrator],
  migrations: { path: 'src/database/migrations' },
  // Production limits: at most 10 connections per instance (instances × max must stay below the
  // database's max_connections), no statement runs past 30 s, a transaction left idle is ended after
  // 60 s, and a request waits at most 5 s for a free connection. Either timeout answers
  // 503 DATABASE_TIMEOUT.
  pool: { max: 10 },
  driverOptions: {
    statement_timeout: 30_000,
    idle_in_transaction_session_timeout: 60_000,
    connectionTimeoutMillis: 5_000,
  },
})
```

```ts
// src/app.ts
export const app = createApp()
  .use(mikroOrm(orm, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
```

Import `orm` where you need it and use `orm.em`. It is the entity manager of the current request or job, so you never fork one or pass one along. As always in MikroORM, `flush()` writes what you created and changed:

```ts
export const bookService = {
  async add(input: { title: string; isbn: string }) {
    const book = orm.em.create(Book, input)
    await orm.em.flush()
    return { id: book.id }
  },
}
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      // locked, so two members cannot both find it available
      const lockMode = LockMode.PESSIMISTIC_WRITE
      const book = await orm.em.findOne(Book, { id: bookId }, { lockMode })
      if (!book?.available) throw LoanError.NOT_AVAILABLE() // nothing is written

      book.available = false
      const loan = orm.em.create(Loan, { memberId, book })
      await orm.em.flush() // writes both, and gives the loan its id
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return { id: loan.id }
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Inside it, `orm.em` is the transaction's, also in other services it calls and in repositories. What you did not flush is flushed at its end. A `transaction()` inside another one is a step of its own: when it fails you can catch the error, and the rest goes on.

An id that the database gives exists after `flush()`, so flush before you put it in an event. A manager you fork yourself with `orm.em.fork()` stays outside.

### Events that are never lost

Create this table in a migration and name it in `outbox`, as above. Events are then saved with your data, and sent after the commit:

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

`mikroOrm(orm, options)` takes your instance and:

| Option | Default | What it does |
|---|---|---|
| `outbox` | none | The table for events |
| `files` | none | The table for the files your app [stored](https://temenosjs.github.io/temenos/guides/storage) |
| `audit` | none | The table for [who changed what](https://temenosjs.github.io/temenos/guides/audit-log#other-databases) |

The plugin reads no environment variables. `DATABASE_URL` belongs to your `db.ts`.

## When it fails

| What happens | What the client gets |
|---|---|
| A value that must be unique exists already | `409 DUPLICATE`, with the field's name |
| A row that is needed elsewhere, or is not there | `409 REFERENCE_ERROR` |
| A required value is missing, or a check fails | `400` |
| A query is too slow, or no connection is free in time | `503 DATABASE_TIMEOUT` |
| The database is down | `500`, and `/ready` answers `503` |

The error names the field, and never the value.

| What you see | Why | Fix |
|---|---|---|
| A change is not saved, and there is no error | It was made outside `transaction()` and never flushed | `await orm.em.flush()` |
| `Using global EntityManager instance methods … is disallowed` | `orm.em` was used outside a request or job | In a script, wrap the work in `runWithContext(app, …)` |
| `mikroOrm() works with Postgres for now` | The instance is for another database | Use `@temenosjs/drizzle` for MySQL and SQLite |
| `no Database provider is installed` | The plugin is missing | `.use(mikroOrm(orm))` before the modules |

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

Each request has entities of its own here too. In the test itself, `orm.em` remembers what it loaded, so read again with `{ refresh: true }` after a request changed it. Give `DATABASE_URL` in `.env.test` a database of its own.

See the [database guide](https://temenosjs.github.io/temenos/guides/database#mikroorm).
