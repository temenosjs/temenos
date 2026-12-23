# @temenosjs/typeorm

Connects your app to Postgres with [TypeORM](https://typeorm.io). You use your entities and repositories as you know them. The plugin adds transactions that span your services, clear errors for the client, events that are never lost, and tests that undo themselves.

For a new app, look at [`@temenosjs/drizzle`](https://temenosjs.github.io/temenos/reference/plugins/drizzle) first. It does more: `resource()`, `tmn db`, column helpers, factories and MySQL or SQLite. Choose TypeORM when you know it, or bring entities from another app.

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx temenos add typeorm
```

This adds the package, TypeORM and `pg`, writes `src/database/db.ts` and `src/database/entities.ts`, connects the plugin in `src/app.ts` and declares `DATABASE_URL` in `src/config/env.ts`.

## Set it up

1. Run Postgres and put its address in `.env`, and in your host's settings for production:

   ```bash
   DATABASE_URL=postgres://postgres:postgres@localhost:5432/library
   ```

2. Describe your tables:

```ts
// src/database/entities.ts
import { EntitySchema } from 'typeorm'

export interface Book {
  id: number
  title: string
  isbn: string
  available: boolean
}
export const BookEntity = new EntitySchema<Book>({
  name: 'Book',
  tableName: 'books',
  columns: {
    id: { type: Number, primary: true, generated: true },
    title: { type: String },
    isbn: { type: String, unique: true },
    available: { type: Boolean, default: true },
  },
})

export interface Loan {
  id: number
  memberId: string
  bookId: number
}
export const LoanEntity = new EntitySchema<Loan>({
  name: 'Loan',
  tableName: 'loans',
  columns: {
    id: { type: Number, primary: true, generated: true },
    memberId: { type: String, name: 'member_id' },
    bookId: { type: Number, name: 'book_id' },
  },
})

export const entities = [BookEntity, LoanEntity]
```

3. Let TypeORM write a migration from them, read it, and run it. Run the second command in your deploy step too:

   ```bash
   bun --bun typeorm migration:generate src/database/migrations/Books -d src/database/db.ts
   bun --bun typeorm migration:run -d src/database/db.ts
   ```

   If the type check complains about the file, write `import type` instead of `import` in its first line.

`tmn db` does not apply, because TypeORM has these commands of its own. Leave `synchronize` off: it changes tables without asking, and can delete data.

Classes with decorators (`@Entity()`, `@Column()`) work too. Add `"experimentalDecorators": true` and `"emitDecoratorMetadata": true` to `compilerOptions` in `tsconfig.json`, and name the classes in `entities`.

## Usage

`src/database/db.ts` has the connection. The plugin opens it when the app starts, so you do not call `db.initialize()`:

```ts
export const db = new DataSource({
  type: 'postgres',
  url: env.DATABASE_URL,
  entities,
  migrations: ['src/database/migrations/*.ts'],
  // Production limits: at most 10 connections per instance (instances × poolSize must stay below the
  // database's max_connections), no statement runs past 30 s, a transaction left idle is ended after
  // 60 s, and a request waits at most 5 s for a free connection. Either timeout answers
  // 503 DATABASE_TIMEOUT.
  poolSize: 10,
  connectTimeoutMS: 5_000,
  extra: { statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 },
})
```

```ts
// src/app.ts
export const app = createApp()
  .use(typeorm(db, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
const books = db.getRepository(BookEntity)
const loans = db.getRepository(LoanEntity)

export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const taken = await books.update({ id: bookId, available: true }, { available: false })
      if (taken.affected !== 1) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await loans.save({ memberId, bookId })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return { id: loan.id }
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Repositories, `db.manager`, query builders, `db.query()` and entities that extend `BaseEntity` all take part, also in other services it calls, so you pass no `manager` along. A `transaction()` inside another one is a step of its own: when it fails you can catch the error, and the rest goes on.

Only a query runner you make yourself with `db.createQueryRunner()` stays outside, because it is a connection of its own.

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

`typeorm(db, options)` takes the data source and:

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

The error names the column, and never the value.

| What you see | Why | Fix |
|---|---|---|
| `No metadata for "Book" was found` | The entity is not listed | Add it to `entities` |
| `typeorm() works with Postgres for now` | The data source is for another database | Use `@temenosjs/drizzle` for MySQL and SQLite |
| Columns are `undefined`, or a decorator throws | `tsconfig.json` lacks the decorator settings | Add the two settings above |
| `no Database provider is installed` | The plugin is missing | `.use(typeorm(db))` before the modules |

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

See the [database guide](https://temenosjs.github.io/temenos/guides/database#typeorm).
