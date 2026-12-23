# @temenosjs/mongodb

Connects your app to [MongoDB](https://www.mongodb.com). You use MongoDB's own driver. The plugin adds transactions that span your services, clear errors for the client, events that are never lost, and tests that undo themselves.

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx tmn add mongodb
```

This adds the package and the driver, writes `src/database/db.ts`, connects the plugin in `src/app.ts` and declares `MONGODB_URL` in `src/config/env.ts`.

## Set it up

1. Transactions need a replica set. MongoDB Atlas has one. On your machine, start one with a single member:

   ```bash
   docker run -d --name mongo -p 27017:27017 mongo:8 --replSet rs0
   docker exec mongo mongosh --quiet --eval \
     'rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "localhost:27017" }] })'
   ```

2. Put its address, with the name of your database, in `.env`, and in your host's settings for production:

   ```bash
   MONGODB_URL=mongodb://localhost:27017/library?replicaSet=rs0
   ```

3. Create your collections and their indexes once, in a script or in `mongosh`. A collection must exist before a transaction first writes to it:

   ```js
   db.createCollection('books')
   db.createCollection('loans')
   db.loans.createIndex({ memberId: 1 })
   ```

`tmn db` does not apply, because MongoDB has no schema to migrate.

## Usage

`src/database/db.ts` has the connection. `mongoDatabase()` is what lets calls join a transaction:

```ts
const client = new MongoClient(env.MONGODB_URL)
export const db = mongoDatabase(client.db())
```

Name your collections once:

```ts
// src/database/collections.ts
export interface Book {
  _id: string // the ISBN
  title: string
  available: boolean
}
export interface Loan {
  memberId: string
  bookId: string
}

export const books = db.collection<Book>('books')
export const loans = db.collection<Loan>('loans')
```

```ts
// src/app.ts
export const app = createApp()
  .use(mongodb(db, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: string) =>
    transaction(async () => {
      const book = await books.findOneAndUpdate(
        { _id: bookId, available: true },
        { $set: { available: false } },
      )
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const { insertedId } = await loans.insertOne({ memberId, bookId })
      emit(LoanOpened, { loanId: String(insertedId) }) // delivered after the commit
      return { id: String(insertedId) }
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Any call through `db` inside takes part, also in other services it calls, so you pass no session along.

MongoDB differs from SQL databases in two ways:

- A `transaction()` inside another one is part of it. There is no step that can fail on its own.
- After an error inside a transaction, the transaction is over. Let the error go up, and do not catch it and carry on.

With `outbox`, events are saved with your data and sent after the commit, so none is lost. The plugin creates that collection's index itself.

## Options

`mongodb(db, options)` takes the wrapped database and:

| Option | Default | What it does |
|---|---|---|
| `outbox` | none | The collection for events |
| `files` | none | The collection for the files your app [stored](https://temenosjs.github.io/temenos/guides/storage) |
| `audit` | none | The collection for [who changed what](https://temenosjs.github.io/temenos/guides/audit-log#prisma-kysely-and-mongodb) |
| `lockTimeoutMs` | `600000` | How long a cron may hold its lock, in ms, before another instance may take it |

The plugin reads no environment variables. `MONGODB_URL` belongs to your `db.ts`.

## When it fails

| What happens | What the client gets |
|---|---|
| A value that must be unique exists already | `409 DUPLICATE`, with the field's name |
| A document does not pass the collection's validator | `400` |
| The database is down | `500`, and `/ready` answers `503` |

| What you see | Why | Fix |
|---|---|---|
| `Transaction numbers are only allowed on a replica set member or mongos` | A server on its own | Start it as a replica set (step 1) |
| A failed transaction left documents behind | A call used the plain driver | Go through the wrapped `db` everywhere |
| `no Database provider is installed` | The plugin is missing | `.use(mongodb(db))` before the modules |

There is no `resource()`, `paginate()` or generated CRUD for MongoDB: write routes with `routes()`.

## Testing

Tests run on a real database. Give `MONGODB_URL` in `.env.test` a database of its own, and empty it before each run:

```ts
it.skipIf(!reachable)('lends a book once', async () => {
  const t = testApp(app)
  const send = (path: string, body: unknown) =>
    t.request(path, {
      method: 'POST',
      user: 'asha',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  await send('/loans/books', { title: 'Dune', isbn: '9780441013593' })

  expect((await send('/loans', { bookId: '9780441013593' })).status).toBe(201)
  expect((await send('/loans', { bookId: '9780441013593' })).status).toBe(409)
  await t.stop()
})
```

`testApp(app, { database: 'rollback' })` runs a test in one transaction and undoes it, as long as no request in it fails inside a transaction of its own.

See the [database guide](https://temenosjs.github.io/temenos/guides/database#mongodb).
To let people sign in, see [Better Auth with MongoDB](https://temenosjs.github.io/temenos/guides/better-auth-databases#mongodb).
