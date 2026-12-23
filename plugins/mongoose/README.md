# @temenosjs/mongoose

Connects your app to [MongoDB](https://www.mongodb.com) through [Mongoose](https://mongoosejs.com). You use your schemas and models as you know them. The plugin adds transactions that span your services, clear errors for the client, events that are never lost, and tests that undo themselves.

If you prefer MongoDB's own driver, without schemas, use [`@temenosjs/mongodb`](https://temenosjs.github.io/temenos/reference/plugins/mongodb).

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx temenos add mongoose
```

This adds the package and Mongoose, writes `src/database/db.ts`, connects the plugin in `src/app.ts` and declares `MONGODB_URL` in `src/config/env.ts`.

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

Mongoose creates the collections and indexes of your models. The plugin waits for that when the app starts, so the first request finds them. `tmn db` does not apply, because MongoDB has no schema to migrate.

## Usage

`src/database/db.ts` has the connection:

```ts
export const db = createConnection(env.MONGODB_URL)
```

Make your models on it, with `db.model()`:

```ts
// src/database/models.ts
export const Book = db.model(
  'Book',
  new Schema({
    title: { type: String, required: true },
    isbn: { type: String, required: true, unique: true },
    available: { type: Boolean, default: true },
  }),
)

export const Loan = db.model(
  'Loan',
  new Schema({
    memberId: { type: String, required: true, index: true },
    bookId: { type: Schema.Types.ObjectId, ref: 'Book', required: true },
  }),
)
```

```ts
// src/app.ts
export const app = createApp()
  .use(mongoose(db, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: string) =>
    transaction(async () => {
      const book = await Book.findOneAndUpdate(
        { _id: bookId, available: true },
        { available: false },
      )
      if (!book) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await Loan.create({ memberId, bookId })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return { id: loan.id as string }
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Every model of the connection takes part, also in other services it calls, so you pass no `session` along.

Three things differ from SQL databases:

- A `transaction()` inside another one is part of it. There is no step that can fail on its own.
- After an error inside a transaction, the transaction is over. Let the error go up, and do not catch it and carry on.
- A document you changed in a transaction that failed keeps those changes in memory. Load it again before you use it.

### An app that already uses Mongoose

Models made with `mongoose.model()` belong to Mongoose's default connection. Call `mongoose.connect(env.MONGODB_URL)` in `db.ts` as before, and export that connection: `export const db = mongoose.connection`. Nothing else changes.

With `outbox`, events are saved with your data and sent after the commit, so none is lost. The plugin creates that collection's index itself.

## Options

`mongoose(db, options)` takes the connection and:

| Option | Default | What it does |
|---|---|---|
| `outbox` | none | The collection for events |
| `files` | none | The collection for the files your app [stored](https://temenosjs.github.io/temenos/guides/storage) |
| `audit` | none | The collection for [who changed what](https://temenosjs.github.io/temenos/guides/audit-log#other-databases) |
| `lockTimeoutMs` | `600000` | How long a cron may hold its lock, in ms, before another instance may take it |

The plugin reads no environment variables. `MONGODB_URL` belongs to your `db.ts`.

## When it fails

| What happens | What the client gets |
|---|---|
| A value that must be unique exists already | `409 DUPLICATE`, with the field's name |
| A document does not fit its schema | `400`, with the field's name |
| An id in the address is not an ObjectId | `400` |
| No connection is free in time | `503 DATABASE_TIMEOUT` |
| The database is down | `500`, and `/ready` answers `503` |

The error names the field, and never the value. Give routes a `body` schema too: it answers before the database is asked, and it is what the API docs show.

| What you see | Why | Fix |
|---|---|---|
| `Transaction numbers are only allowed on a replica set member or mongos` | A server on its own | Start it as a replica set (step 1) |
| `the connection was never opened` | `createConnection()` without an address, or `mongoose.connect()` was not called | Open it in `db.ts` |
| `the indexes of the model 'Book' could not be made` in the log | The data breaks the index, for example two books with one ISBN | Clean up the data and start again |
| `no Database provider is installed` | The plugin is missing | `.use(mongoose(db))` before the modules |

There is no `resource()`, `paginate()` or generated CRUD for MongoDB: write routes with `routes()`.

## Testing

The test runs on a real database, in one transaction that is undone at the end, so tests leave nothing behind. A request that fails in the database ends that transaction, so test such a case without `database: 'rollback'`:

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
  const { id } = (await added.json()) as { id: string }

  expect((await send('/loans', { bookId: id })).status).toBe(201)
  expect((await send('/loans', { bookId: id })).status).toBe(409)
  await t.stop()
})
```

Give `MONGODB_URL` in `.env.test` a database of its own.

See the [database guide](https://temenosjs.github.io/temenos/guides/database#mongoose).
