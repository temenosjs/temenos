# @temenosjs/prisma

Connects your app to Postgres with [Prisma](https://www.prisma.io) (version 7, with a driver adapter). You write normal Prisma queries. The plugin adds transactions that span your services, clear errors for the client, events that are never lost, and tests that undo themselves.

[`@temenosjs/drizzle`](https://temenosjs.github.io/temenos/reference/plugins/drizzle) does more: `resource()`, column helpers, factories and MySQL or SQLite. Choose Prisma when your team knows it, or has a schema already.

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx tmn add prisma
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

3. Write the migration, run it, and build the client. Do this again whenever the schema changes:

   ```bash
   bunx tmn db generate
   bunx tmn db migrate
   bunx prisma generate
   ```

## Usage

`src/database/db.ts` has the connection. `database()` around the client is what lets queries join a transaction:

```ts
const adapter = new PrismaPg({
  connectionString: env.DATABASE_URL,
  max: 10,
  statement_timeout: 30_000,
  idle_in_transaction_session_timeout: 60_000,
  connectionTimeoutMillis: 5_000,
})

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(new PrismaClient({ adapter }))
```

Add the plugin in `src/app.ts`:

```ts
createApp()
  .use(prisma(db, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const { count } = await db.book.updateMany({
        where: { id: bookId, available: true },
        data: { available: false },
      })
      if (count === 0) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await db.bookLoan.create({ data: { memberId, bookId } })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return loan
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Any query through `db` inside takes part, also in other services it calls, so you pass nothing along. A `transaction()` inside another one is a step of its own: when it fails you can catch the error, and the rest goes on.

Prisma ends a transaction after 5 seconds. Give a slow one more time:

```ts
prisma(db, { transaction: { timeout: 20_000 } }) // 20 seconds
```

### Events that are never lost

Add this model and name its table in `outbox`, as above. Events are then saved with your data, and sent after the commit:

```prisma
model OutboxEvent {
  id            String    @id
  name          String
  payload       Json
  requestId     String?   @map("request_id")
  userId        String?   @map("user_id")
  tenantId      String?   @map("tenant_id")
  createdAt     DateTime  @default(now()) @map("created_at") @db.Timestamptz()
  attempts      Int       @default(0)
  nextAttemptAt DateTime  @default(now()) @map("next_attempt_at") @db.Timestamptz()
  lockedUntil   DateTime? @map("locked_until") @db.Timestamptz()
  deliveredAt   DateTime? @map("delivered_at") @db.Timestamptz()
  failedAt      DateTime? @map("failed_at") @db.Timestamptz()
  lastError     String?   @map("last_error")
  done          Json      @default("[]")

  @@index([nextAttemptAt], map: "outbox_events_due_idx")
  @@map("outbox_events")
}
```

## Options

`prisma(db, options)` takes the wrapped client and:

| Option | Default | What it does |
|---|---|---|
| `outbox` | none | The table for events |
| `files` | none | The table for the files your app [stored](https://temenosjs.github.io/temenos/guides/storage) |
| `audit` | none | The table for [who changed what](https://temenosjs.github.io/temenos/guides/audit-log#prisma-kysely-and-mongodb) |
| `transaction` | Prisma's: `{ maxWait: 2000, timeout: 5000 }` | How long a transaction may wait for a connection, and run, in ms |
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
| `Transaction already closed` | It took more than 5 seconds | Move slow work, such as calls to other services, out of it, or raise `timeout` |
| `Cannot find module './generated/client'` | The client was not built | `bunx prisma generate`, also in your build and CI |
| `prisma generate` is not available in Prisma 8 | The `prisma` package moved to 8, which has no generated client; the plugin works with 7 | `bun add -d prisma@7` |
| A query inside `transaction()` does nothing | Prisma runs a query only when it is awaited | `await` it |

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
