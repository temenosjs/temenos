# @temenosjs/prisma

Connects your app to Postgres with [Prisma](https://www.prisma.io) (version 8; an app on version 7 [keeps working](#prisma-7)). You write normal Prisma queries. The plugin adds transactions that span your services, clear errors for the client, events that are never lost, and tests that undo themselves.

[`@temenosjs/drizzle`](https://temenosjs.github.io/temenos/reference/plugins/drizzle) does more: `resource()`, column helpers, factories and MySQL or SQLite. Choose Prisma when your team knows it, or has a schema already.

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx temenos add prisma
```

This adds the package and Prisma, writes `prisma/schema.prisma`, `prisma.config.ts` and `src/database/db.ts`, connects the plugin in `src/app.ts` and declares `DATABASE_URL` in `src/config/env.ts`.

## Set it up

1. Run Postgres and put its address in `.env`, and in your host's settings for production:

   ```bash
   DATABASE_URL=postgres://postgres:postgres@localhost:5432/library
   ```

2. Describe your tables in `prisma/schema.prisma`:

   ```prisma
   model Book {
     id        Int     @id @default(autoincrement())
     title     String
     isbn      String  @unique
     available Boolean @default(true)

     @@map("books")
   }

   model BookLoan {
     id       Int    @id @default(autoincrement())
     memberId String @map("member_id")
     bookId   Int    @map("book_id")

     @@map("book_loans")
   }
   ```

3. Write the migration, read it, and run it. Do this again whenever the schema changes:

   ```bash
   bunx temenos db generate --name books
   bunx temenos db migrate
   ```

   `tmn db generate` also writes `src/database/contract.json` and `contract.d.ts`. Your client reads them, so commit them with the migration. There is no client to generate.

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

// `database()` makes every query join the open `transaction()` automatically. Write
// `db.orm.public.Book` where you use it: a constant made from it once would stay outside.
export const db = database(
  postgres({ contract: contractFromJson<Contract>(contractJson), pg: pool }),
)
```

Add the plugin in `src/app.ts`:

```ts
createApp()
  .use(prisma(db, { pool, outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const book = await db.orm.public.Book.where({ id: bookId, available: true }).updateFirst({
        available: false,
      })
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await db.orm.public.BookLoan.create({ memberId, bookId })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return loan
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Any query through `db` inside takes part, also in other services it calls, so you pass nothing along. A `transaction()` inside another one is a step of its own: when it fails you can catch the error, and the rest goes on.

Write `db.orm.public.Book` where you use it. A constant made from it at the top of a file (`const books = db.orm.public.Book`) keeps the plain connection, and its queries stay outside the transaction.

`updateFirst()` with the `id` in its filter checks the whole filter again as it writes, so two people cannot borrow the same book. Without the `id` it looks for a row first and then changes that row by its id only. Use `updateAndCount()` there.

A transaction may run as long as it needs. Set a limit, for all of them:

```ts
prisma(db, { pool, transaction: { timeout: 20_000 } }) // 20 seconds
```

For SQL the ORM has no method for, name the type of each column you read:

```ts
const statement = db.raw.sql`select title from books order by length(title) desc limit ${limit}`
return db.query(statement.returnsRow({ title: 'pg/text@1' }).build())
```

### Events that are never lost

Add this model and name its table in `outbox`, as above. Events are then saved with your data, and sent after the commit:

```prisma
model OutboxEvent {
  id            String                  @id
  name          String
  payload       Json(storage: jsonb)
  requestId     String?                 @map("request_id")
  userId        String?                 @map("user_id")
  tenantId      String?                 @map("tenant_id")
  createdAt     DateTime(precision: 6)  @default(now()) @map("created_at")
  attempts      Int                     @default(0)
  nextAttemptAt DateTime(precision: 6)  @default(now()) @map("next_attempt_at")
  lockedUntil   DateTime(precision: 6)? @map("locked_until")
  deliveredAt   DateTime(precision: 6)? @map("delivered_at")
  failedAt      DateTime(precision: 6)? @map("failed_at")
  lastError     String?                 @map("last_error")
  done          Json(storage: jsonb)    @default(json`[]`)

  @@index([nextAttemptAt], map: "outbox_events_due_idx")
  @@map("outbox_events")
}
```

`precision: 6` matters: times are otherwise cut to milliseconds, and an event could wait a moment longer than it should.

## Options

`prisma(db, options)` takes the wrapped client and:

| Option | Default | What it does |
|---|---|---|
| `pool` | none | The `Pool` of your client, so `/metrics` shows its connections |
| `outbox` | none | The table for events |
| `files` | none | The table for the files your app [stored](https://temenosjs.github.io/temenos/guides/storage) |
| `audit` | none | The table for [who changed what](https://temenosjs.github.io/temenos/guides/audit-log#other-databases) |
| `transaction` | none | `{ timeout }`: how long a transaction may run, in ms. Waiting for a connection is limited by the pool |
| `lockTimeoutMs` | `600000` | How long a cron may hold its lock, in ms |

The names are those of the tables (`@@map`), not of the models. The plugin reads no environment variables. `DATABASE_URL` belongs to your `db.ts`.

## When it fails

| What happens | What the client gets |
|---|---|
| A value that must be unique exists already | `409 DUPLICATE`, with the field's name |
| A row that is needed elsewhere, or is not there | `409 REFERENCE_ERROR` |
| A required value is missing, or a check fails | `400` |
| A query is too slow, or no connection is free in time | `503 DATABASE_TIMEOUT` |
| The database is down | `500`, and `/ready` answers `503` |

| What you see | Why | Fix |
|---|---|---|
| A failed transaction left rows behind | A query used the plain Prisma client | Import the wrapped `db` everywhere |
| `ORM.MUTATION_ROW_MISSING` when you create a row | The schema does not say which Postgres you run | Keep the `capabilities` block that `tmn add prisma` wrote |
| A warning that the contract does not match the database | A migration has not run yet | `tmn db migrate` |
| `NEEDS_ANSWER` from `tmn db generate` | A field or table went away, and its data with it | Run the command it prints: `--delete` if you mean it, `--rename` if it has a new name |
| `CLI.CONFIG_MISSING_MARKER` from `prisma` | It found a `prisma.config.ts` written for Prisma 7 | Finish the move to 8, or stay on `prisma@7` |
| A query inside `transaction()` does nothing | Prisma runs a query only when it is awaited | `await` it |

## Prisma 7

An app on Prisma 7 works as before: `prisma(db)` takes its client, and `tmn db generate`, `tmn db migrate` and `tmn add better-auth` see which version you have. Nothing forces you to move.

- Keep `prisma` on 7 (`bun add -d prisma@7`). A plain `bun add -d prisma` installs 8, which has no `prisma generate`.
- `transaction` also takes `maxWait` there, and Prisma's own limits apply until you set them: 5000 ms to run, 2000 ms to wait.
- Moving to 8 means rewriting your queries (`db.book.findMany()` becomes `db.orm.public.Book.all()`), so do it as a task of its own, with [Prisma's upgrade guide](https://www.prisma.io/docs).

## Testing

The test runs on a real database, in one transaction that is undone at the end, so tests leave nothing behind:

```ts
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(appOf(), { database: 'rollback' }) // undone at the end of the test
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
  expect(slow()).toBeDefined()
  await t.stop()
})
```

Give `DATABASE_URL` in `.env.test` a database of its own.

See the [database guide](https://temenosjs.github.io/temenos/guides/database).
To let people sign in, see [Better Auth with Prisma](https://temenosjs.github.io/temenos/guides/better-auth-databases#prisma).
