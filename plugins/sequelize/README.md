# @temenosjs/sequelize

Connects your app to Postgres with [Sequelize](https://sequelize.org) 6. You use your models as you know them. The plugin adds transactions that span your services, clear errors for the client, events that are never lost, and tests that undo themselves.

For a new app, look at [`@temenosjs/drizzle`](https://temenosjs.github.io/temenos/reference/plugins/drizzle) first. It does more: `resource()`, `tmn db`, column helpers, factories and MySQL or SQLite. Choose Sequelize when you bring models from another app.

## Install

In an app made without a database (`bunx temenos new library --database none`):

```bash
bunx temenos add sequelize
```

This adds the package, Sequelize, `pg` and [Umzug](https://github.com/sequelize/umzug) (Sequelize's migrations), writes `src/database/db.ts` and `src/database/migrate.ts`, connects the plugin in `src/app.ts` and declares `DATABASE_URL` in `src/config/env.ts`.

## Set it up

1. Run Postgres and put its address in `.env`, and in your host's settings for production:

   ```bash
   DATABASE_URL=postgres://postgres:postgres@localhost:5432/library
   ```

2. Make the tables in a migration. The first command writes an example into `src/database/migrations`, and the second runs what did not run yet. Run that one in your deploy step too:

   ```bash
   bun src/database/migrate.ts create --name books.ts
   bun src/database/migrate.ts up
   ```

3. Describe the tables as models. The types and `DataTypes` come from `sequelize`, and `db` from `src/database/db.ts`:

```ts
// src/modules/books/books.model.ts
export class Book extends Model<InferAttributes<Book>, InferCreationAttributes<Book>> {
  declare id: CreationOptional<number>
  declare title: string
  declare isbn: string
  declare available: CreationOptional<boolean>
}
Book.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    title: { type: DataTypes.TEXT, allowNull: false },
    isbn: { type: DataTypes.TEXT, allowNull: false, unique: true },
    available: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  { sequelize: db, tableName: 'books' },
)
```

Leave `sync()` for experiments: with `alter` or `force` it changes and deletes tables without asking.

## Usage

`src/database/db.ts` has the connection:

```ts
export const db = new Sequelize(env.DATABASE_URL, {
  logging: false,
  define: { underscored: true, timestamps: false },
  // Production limits: at most 10 connections per instance (instances × max must stay below the
  // database's max_connections), no statement runs past 30 s, a transaction left idle is ended after
  // 60 s, and a request waits at most 5 s for a free connection. Either timeout answers
  // 503 DATABASE_TIMEOUT.
  pool: { max: 10, acquire: 5_000 },
  dialectOptions: { statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 },
})
```

```ts
// src/app.ts
export const app = createApp()
  .use(sequelize(db, { outbox: 'outbox_events' })) // before the modules
  .use(loanRoutes)
```

Lend a book: two writes that belong together.

```ts
// src/modules/loans/loans.service.ts
export const loanService = {
  borrow: (memberId: string, bookId: number) =>
    transaction(async () => {
      const where = { id: bookId, available: true }
      const [taken] = await Book.update({ available: false }, { where })
      if (taken !== 1) throw LoanError.NOT_AVAILABLE() // nothing is written

      const loan = await Loan.create({ memberId, bookId })
      emit(LoanOpened, { loanId: loan.id }) // delivered after the commit
      return { id: loan.id }
    }),
}
```

Everything between `transaction(` and its end happens or none of it does. Models, associations, `findOrCreate()`, `bulkCreate()`, hooks and `db.query()` all take part, also in other services it calls, so you pass no `{ transaction }` along. A `transaction()` inside another one is a step of its own: when it fails you can catch the error, and the rest goes on.

To keep one query outside, give it `transaction: null`.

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

`sequelize(db, options)` takes your instance and:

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

A value that your model refuses (`allowNull`, `validate`) is a `400` as well.

| What you see | Why | Fix |
|---|---|---|
| Fields of a model are `undefined` | They are declared without `declare`, so the class hides them | `declare title: string` |
| `Please install pg package manually` | `pg` is missing | `bun add pg` |
| `bun audit` names `uuid` | Sequelize 6 asks for an old version. It does not use the functions the advisory is about | `"overrides": { "uuid": "11.1.1" }` in `package.json` |
| `sequelize() works with Postgres for now` | The instance is for another database | Use `@temenosjs/drizzle` for MySQL and SQLite |
| `no Database provider is installed` | The plugin is missing | `.use(sequelize(db))` before the modules |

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

See the [database guide](https://temenosjs.github.io/temenos/guides/database#sequelize).
