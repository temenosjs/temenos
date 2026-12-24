# Use your database

`database()` wraps your Drizzle client once. After that you import `db` anywhere and write normal
Drizzle. When your code runs inside `transaction()`, `db` uses that transaction automatically, so
services never pass a transaction around.

## Quick start

`tmn new` writes this when you choose a database, and `tmn add drizzle` adds it to an app that has
none (`--database mysql` or `sqlite` for another dialect).

```ts include=snippets/database/db.ts#db
```

`db` has exactly the type of the Drizzle client: `db.select()`, `db.insert()`, relations, raw `sql`,
and `db.transaction()` all work and are fully typed.

Then connect it to the app in `app.ts` with the Drizzle plugin, before the modules that use it:

```bash
bun add @temenosjs/drizzle
```

```ts include=snippets/transactions/loans.ts#app
```

## Transactions

Wrap writes that belong together in `transaction()`. Every query through `db` inside it, in any
service it calls, joins the transaction. It commits when the callback finishes and rolls back when it
throws; the error is rethrown, so a thrown `LoanError.NOT_AVAILABLE()` still becomes a `409`.

```ts include=snippets/transactions/loans.ts#service
```

A `transaction()` inside another one opens a **savepoint**. If the inner one throws, only its writes
are undone; the outer one can catch the error and commit the rest. Above, a fine that cannot be
charged does not stop the book from being returned:

```http
POST /loans/1/return   { "lateDays": 20 }

200 { "returned": true, "fined": false }   // book returned, no fine row stored
```

If the outer transaction fails later, the inner one's writes are undone too.

`transaction()` returns what the callback returns, with its type.

## How it behaves

| Where the code runs | `db` uses |
|---|---|
| Outside a transaction | your client (each query commits on its own) |
| Inside `transaction()` | that transaction (same connection, same snapshot) |
| Inside a nested `transaction()` | its savepoint |

Each request or job has its own transaction scope: two requests running at once never share one.
If your app has two databases, wrap each; a transaction of one is never used by the other.
Wrapping an already wrapped client returns it unchanged.

Nested transactions started at the same time (`Promise.all([transaction(a), transaction(b)])`) run one
after the other: savepoints share one connection, and run together one's rollback would undo the
others. Plain queries inside one transaction also share that connection, so don't run them in
parallel there; `await` them one by one.

A request that was answered `408` (see [Limits](limits.md)) can no longer commit: its open
`transaction()` rolls back when the callback ends, and a new one throws `REQUEST_TIMEOUT`. A slow
query itself keeps running in the database until its statement timeout stops it (below).

A `transaction()` that had to wait for a connection looks again when the connection comes: when the
request was answered `408` meanwhile, or its client has closed the connection before the
transaction began, the callback does not run and the connection goes to the next request. So a
burst of requests nobody waits for any more does not keep the pool busy. A transaction that has
begun is not stopped when the client leaves: it finishes and commits.

## Pool size and timeouts

`tmn new` writes `src/database/db.ts` with limits fit for production:

```ts
const client = new SQL({
  url: env.DATABASE_URL,
  max: 10, // connections per instance
  connection: { statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 },
})
export const db = database(drizzle({ client, schema }))
```

- **`max`**: the connections one instance opens. Every instance has its own pool, so keep
  `instances × max` below the database's `max_connections` (with room for migrations and your own
  sessions). More connections than the database has cores rarely makes it faster.
- **`statement_timeout`**: Postgres stops a statement that runs longer (ms). One slow query then cannot
  hold a connection, and in the end the whole pool, for as long as it runs.
- **`idle_in_transaction_session_timeout`**: ends a transaction left open and idle, which would
  otherwise keep its locks.

A statement stopped by its timeout, or a wait for a free connection that timed out, answers
`503 DATABASE_TIMEOUT` with `Retry-After: 1` instead of a 500, is logged as a warning and is counted
in `temenos_db_timeouts_total{kind="statement"|"connection"}` on `/metrics`. In production the Drizzle
plugin warns once at startup when the connection has no statement timeout. Migrations run through
drizzle-kit on their own connection, so a long migration is not stopped. To give one slow report more
time, raise it inside its transaction: `` await db.execute(sql`set local statement_timeout = '5min'`) ``.

Other drivers take the same settings in their own words:

| Driver | Pool size | Statement timeout | Wait for a connection |
|---|---|---|---|
| Bun's `SQL` | `max` | `connection: { statement_timeout }` | `connectionTimeout` (s) |
| node-postgres `Pool` (Kysely, Prisma) | `max` | `statement_timeout` | `connectionTimeoutMillis` |
| postgres.js | `max` | `connection: { statement_timeout }` | `connect_timeout` (s) |
| mysql2 `createPool` | `connectionLimit` | `max_execution_time` (MySQL) or `max_statement_time` (MariaDB) for the app's user | `connectTimeout` |
| MongoDB | `maxPoolSize` | `maxTimeMS` per operation | `waitQueueTimeoutMS` |

Or set the timeouts on the database role, for every client at once:
`ALTER ROLE app SET statement_timeout = '30s'`.

`/metrics` shows how the pool copes (see [Health, readiness and metrics](./operations.md#metrics)):
`temenos_db_transaction_wait_seconds`, how long each transaction waited for its connection, works with
every driver; where the driver counts its connections (node-postgres, Neon, mysql2) you also get busy,
idle and waiting connections. A wait that keeps growing means the pool is too small for the load, or
connections are held too long by slow queries or long transactions. The log names both kinds of
trouble without any setup: see [Slow queries and N+1](./logging.md#slow-queries-and-n-1).

## Indexes

Without an index the database reads the whole table for every query. It is fast with a hundred rows
and stops the app with a million. Add one for:

- **every foreign key** you look things up by. Postgres does not make these itself (MySQL does);
- **the columns you filter and sort by** in lists, in that order: `where member_id = ? order by
  created_at` wants an index on `(member_id, created_at)`.

```ts
export const loans = pgTable('loans', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  memberId: integer().notNull().references(() => members.id),
  createdAt: timestamp().notNull().defaultNow(),
}, (table) => [index('loans_member_idx').on(table.memberId, table.createdAt)])
```

Every index slows writes a little, so add those a query needs. To see why a query from the log is
slow, run it in `psql` with real values after `explain (analyze, buffers)`: `Seq Scan` on a large table
is a missing index. On a large live table create it by hand with `create index concurrently`, which
does not block writes, outside a migration's transaction; `tmn doctor` points at migrations that
would block.

## MySQL and MariaDB

The same package serves MySQL 8+ and MariaDB 10.6+. Import the plugin, the tables and the column
helpers from the `/mysql` entry points; `db`, `transaction()`, `resource()`, `paginate()`,
`defineFactory()` and `defineSeed()` work as they do on Postgres.

```bash
bun add @temenosjs/drizzle drizzle-orm mysql2
```

```ts include=snippets/database/mysql.ts#schema
```

```ts include=snippets/database/mysql.ts#db
```

What differs from Postgres:

- There is no `RETURNING`, so `resource()`, `defineFactory()` and `updateVersioned()` read a row
  back after writing it. That needs a single-column primary key (an auto-increment id, or a value you
  set or a `$defaultFn` such as a uuid).
- Times are stored as UTC `DATETIME(3)`, so they round-trip whatever the server's time zone.
- Search is case-insensitive through the column's collation (the default collations are).
- Cron jobs use `GET_LOCK`, held on one connection until the job ends.
- Errors map as on Postgres: unique → `409 DUPLICATE`, foreign key → `409 REFERENCE_ERROR`,
  not-null/check → `400`, with the field named by your schema's property.
- The queue is not pg-boss: use `@temenosjs/bullmq` (Redis) or the in-memory queue.

```bash
docker compose up -d mysql   # MySQL 8.4 on localhost:13069
```

Tests read `TEST_MYSQL_URL` (default `mysql://temenos:temenos@127.0.0.1:13069/temenos_test`).

## SQLite and libsql (Turso)

`@temenosjs/drizzle/sqlite` is the same plugin for SQLite: `bun:sqlite` (`drizzle-orm/bun-sqlite`) and
libsql, local or Turso (`drizzle-orm/libsql`, with `@libsql/client`). `db`, `transaction()`,
`resource()`, `paginate()`, `defineFactory()` and `defineSeed()` work as they do on Postgres.

```ts include=snippets/database/sqlite.ts#schema
```

```ts include=snippets/database/sqlite.ts#db
```

What differs from Postgres:

- **Transactions.** Drizzle's `bun:sqlite` transactions are synchronous, so Temenos JS runs its own: a
  connection per transaction for a database file (in WAL mode), savepoints for nested ones. A
  `:memory:` database has one connection, so its transactions run one at a time (fine for tests).
- **One writer.** On a local file, transactions queue behind each other, and a plain write made while
  another request's transaction is open fails at once with `SQLITE_BUSY`, because waiting would freeze the
  process. Reads are not affected. Do writes inside `transaction()`. A remote Turso server has no such limit.
- **No cron lock.** SQLite has no lock shared between processes, so the plugin provides none: a cron
  job runs on every instance, and a warning says so at the first one. Run one instance, or add
  `@temenosjs/bullmq` to schedule through Redis.
- Foreign keys are switched on for you (SQLite ignores them otherwise).
- Times are whole milliseconds since the epoch, so they round-trip exactly and need no time zone.
- A foreign key error names no field (SQLite does not say which column), and cannot tell a missing
  parent from a parent still in use; unique and not-null errors name the field as on Postgres.
- Search uses `LIKE`, which is case-insensitive for ASCII text only.
- The queue is not pg-boss: use `@temenosjs/bullmq` or the in-memory queue.

## Read replicas

Give `database()` a second client connected to a replica, and reads go there:

```ts
const primary = drizzle({ client: new SQL(env.DATABASE_URL), schema })
const replica = drizzle({ client: new SQL(env.DATABASE_REPLICA_URL), schema })
export const db = database(primary, { replica })
```

- Outside `transaction()`, `db.select()`, `db.selectDistinct()`, `db.$count()` and `db.query` use the replica.
  Everything else uses the primary: inserts, updates, deletes, `db.execute()` (it may write) and anything inside
  `transaction()`.
- **A request sees its own writes.** Once a request has written (any call that is not a read, or a
  `transaction()`), its later reads use the primary. The next request starts on the replica again. Other
  requests can still see slightly old data: that is what a replica is.
- A script or other code outside a request or job run is not tracked, so it uses the primary for everything.
- This works for clients with these methods (Drizzle, Kysely). Prisma's queries are not routed.
- `/ready` checks the primary only.

## Hosted and serverless Postgres

The plugin takes any Drizzle Postgres client, so a hosted database is a different `drizzle(...)` line in
`src/database/db.ts` and nothing else. These drivers are tested: Bun's `SQL` (the default), `node-postgres`,
`postgres.js` and Neon's serverless driver.

```ts
// Supabase, RDS, Render, Railway, Fly... any host that gives a Postgres URL: node-postgres
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
export const db = database(drizzle({ client: new Pool({ connectionString: env.DATABASE_URL }), schema }))

// Neon: the serverless driver over WebSockets (a Pool, so transactions work)
import { Pool, neonConfig } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-serverless'
export const db = database(drizzle({ client: new Pool({ connectionString: env.DATABASE_URL }), schema }))
```

- **Neon:** use `drizzle-orm/neon-serverless`. `drizzle-orm/neon-http` cannot hold a transaction open, so
  `transaction()` fails with a message saying so. On Bun, `neonConfig.webSocketConstructor` is not needed.
- **Supabase:** a normal Postgres. Use the direct or session-pooler URL, or the transaction pooler (port 6543)
  with prepared statements off (`postgres(url, { prepare: false })` for `postgres.js`). The cron lock is a
  transaction-level advisory lock, so it works through the transaction pooler too.
- **PlanetScale:** the Postgres product is a normal Postgres (use `node-postgres` as above); the MySQL product
  is `@temenosjs/drizzle/mysql` with `mysql2` over TLS. PlanetScale's HTTP driver is not supported. Remove
  `sslrootcert=system` from the copied Postgres URL: `node-postgres` reads it as a file name and fails with
  `ENOENT`; it checks against the system certificates without it.
- Tests: `docker compose up -d postgres wsproxy` runs the same checks over every driver (the Neon driver talks to
  a local WebSocket proxy, the way it talks to Neon). The same checks can run against Neon, Supabase,
  PlanetScale and Turso themselves when their URLs are set (`plugins/drizzle/test/hosted.test.ts`).

## Prisma

`@temenosjs/prisma` connects a Prisma client to the app: Prisma 8, or [Prisma 7](#prisma-7). It covers the
database contract only: `transaction()` (nested ones are savepoints), `/ready`, constraint errors, the
outbox, the files table, the audit log and the cron lock. You write queries with Prisma and routes with `routes()`;
`resource()`, the column helpers and `paginate()` are Drizzle's and are not available. Postgres only for now.

```bash
tmn add prisma --yes     # on an app created with --database none
```

It writes `prisma.config.ts`, `prisma/schema.prisma` and `src/database/db.ts`:

```ts
// src/database/db.ts
export const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10 })
export const db = database(
  postgres({ contract: contractFromJson<Contract>(contractJson), pg: pool }),
)

// src/app.ts
createApp().use(prisma(db, { pool })).use(loanRoutes)
```

Describe your tables in `prisma/schema.prisma`, then:

```bash
tmn db generate --name books   # writes the migration, and the contract your client reads
tmn db migrate
```

Commit all of it: `prisma/migrations`, `src/database/contract.json` and `src/database/contract.d.ts`.

After that `db.orm.public.Loan.create(...)` inside `transaction()` joins the open transaction, as with Drizzle.
Await queries one by one inside a transaction. Write `db.orm.public.Loan` where you use it: a constant made from
it at the top of a file keeps the plain connection, and its queries stay outside.

Errors: a unique violation answers `409 DUPLICATE`, a foreign key `409 REFERENCE_ERROR`, a missing required
value or a check constraint `400`. The error names the constraint, never a value.

To keep events (and files) durable, add models for them to `schema.prisma` and name their tables:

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

```ts
createApp().use(prisma(db, { pool, outbox: 'outbox_events' }))
```

The files table is the same idea (`prisma(db, { pool, files: 'files' })`):

```prisma
model StoredFile {
  key         String                  @id
  size        BigInt
  contentType String                  @map("content_type")
  private     Boolean                 @default(true)
  pii         Boolean                 @default(false)
  ownerType   String?                 @map("owner_type")
  ownerId     String?                 @map("owner_id")
  createdAt   DateTime(precision: 6)  @default(now()) @map("created_at")
  confirmedAt DateTime(precision: 6)? @map("confirmed_at")

  @@index([ownerType, ownerId], map: "files_owner_idx")
  @@map("files")
}
```

For a history of who changed what, add the [audit log](./audit-log.md#other-databases) table
(`prisma(db, { pool, audit: 'audit_log' })`).

**Migrations.** `tmn db generate` runs `prisma contract emit` and `prisma migration plan`. It writes
`prisma/migrations/app/<time>_<name>/migration.ts` for you to read and prints its SQL. When a change would lose
data, such as a field that went away, Prisma asks whether you renamed or deleted it; without a terminal the
command stops with `NEEDS_ANSWER` and prints what to run. `--custom` writes an empty one to fill in by hand.
`tmn db migrate` runs `prisma db migrate`, and `tmn db studio` opens Prisma Studio. `tmn db seed` and
`tmn gen resource` are Drizzle's and say so.

### Prisma 7

An app on Prisma 7 (a generated `PrismaClient` with `PrismaPg`) keeps working with the same plugin:
`prisma(db)`. What differs:

- `tmn db generate` runs `prisma migrate dev --create-only`, `tmn db migrate` runs `prisma migrate deploy`, and
  you run `bunx prisma generate` after a change of the schema.
- **Prisma 7 ends a transaction after 5 seconds** and waits 2 seconds for a connection. Change both with
  `prisma(db, { transaction: { timeout, maxWait } })`.
- In the models above write `Json` for `Json(storage: jsonb)`, `DateTime @db.Timestamptz()` for
  `DateTime(precision: 6)`, and `@default("[]")` for `` @default(json`[]`) ``.
- Install `prisma@7`: a plain `bun add -d prisma` gets 8, which has no `prisma generate`.

To let people sign in, see [Better Auth with Prisma](/guides/better-auth-databases#prisma).

## Kysely

`@temenosjs/kysely` connects a [Kysely](https://kysely.dev) instance to the app. It covers the database
contract only, like the Prisma plugin: `transaction()` (nested ones are savepoints), `/ready`, constraint errors,
the outbox, the files table, the audit log and the cron lock. You write queries with Kysely and routes with `routes()`.
Postgres only for now.

```bash
tmn add kysely --yes     # on an app created with --database none
```

`tmn add kysely` writes `src/database/db.ts` and `src/database/types.ts` (your table types, `DB`):

```ts
// src/database/db.ts
export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  statement_timeout: 30_000,
  idle_in_transaction_session_timeout: 60_000,
  connectionTimeoutMillis: 5_000,
})
export const db = database(new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }))

// src/app.ts
createApp().use(kysely(db, { pool })).use(loanRoutes)
```

Kysely does not hand its pool out, so pass it as `{ pool }`: `/metrics` then shows its busy, idle and
waiting connections (see [Pool size and timeouts](#pool-size-and-timeouts)).

Inside `transaction()`, `db.insertInto(...)` and every other query join the open transaction. Errors map as
with Drizzle: unique → `409 DUPLICATE`, foreign key → `409 REFERENCE_ERROR` (both name the columns, never the
values), not-null and check → `400`.

Kysely has no migration tool and no seeds, so `tmn db` and `tmn gen resource` say so; create tables with
your own SQL or Kysely's `Migrator`. For durable events and files, create the tables and name them:

```sql
create table outbox_events (
  id text primary key, name text not null, payload jsonb not null, request_id text, user_id text, tenant_id text,
  created_at timestamptz not null default now(), attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(), locked_until timestamptz,
  delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]'
);
```

```ts
createApp().use(kysely(db, { outbox: 'outbox_events' }))
```

The files table is the same idea (`kysely(db, { files: 'files' })`); its columns are in
`plugins/kysely/test/fixtures/library.ts`. For a history of who changed what, add the
[audit log](./audit-log.md#other-databases) table (`kysely(db, { audit: 'audit_log' })`).

## TypeORM

`@temenosjs/typeorm` connects a [TypeORM](https://typeorm.io) `DataSource` to the app. It covers the database
contract only, like the Prisma and Kysely plugins: `transaction()` (nested ones are savepoints), `/ready`, constraint
errors, pool figures, the outbox, the files table, the audit log and the cron lock. You write entities and
repositories with TypeORM and routes with `routes()`. Postgres only for now.

```bash
tmn add typeorm --yes     # on an app created with --database none
```

`tmn add typeorm` writes `src/database/db.ts` and `src/database/entities.ts`, where you list your entities:

```ts
// src/app.ts
createApp().use(typeorm(db, { outbox: 'outbox_events' })).use(loanRoutes)
```

- **Everything joins `transaction()` by itself:** repositories (also those made once at the top of a file),
  `db.manager`, query builders, `db.query()` and entities that extend `BaseEntity`. Pass no `manager` along. Only a
  query runner you make with `db.createQueryRunner()` stays outside.
- **TypeORM's own `db.transaction()`** inside `transaction()` is a savepoint of it. On its own it works as in plain
  TypeORM, and only its `manager` takes part, so use `transaction()`.
- **The plugin opens the connection** when the app starts. In a script, call `db.initialize()` yourself.
- **Migrations are TypeORM's:** `bun --bun typeorm migration:generate` and `migration:run`, both with
  `-d src/database/db.ts`. `tmn db` and `tmn gen resource` say so.
- **Entities** are `EntitySchema` objects or classes with decorators. Decorators need two settings in
  `tsconfig.json`; see [the plugin's page](/reference/plugins/typeorm).
- **Outbox, files and [audit log](./audit-log.md#other-databases):** the same tables as with Kysely above.

## MikroORM

`@temenosjs/mikro-orm` connects a [MikroORM](https://mikro-orm.io) 7 instance to the app. It covers the database
contract only, like the TypeORM plugin, on Postgres for now. You write entities and `orm.em` calls, and routes with
`routes()`.

```bash
tmn add mikro-orm --yes     # on an app created with --database none
```

```ts
// src/app.ts
createApp().use(mikroOrm(orm, { outbox: 'outbox_events' })).use(loanRoutes)
```

- **`orm.em` is the entity manager of the current request or job,** and inside `transaction()` the transaction's.
  Import `orm` anywhere; do not fork a manager or pass one along. Two requests never share entities.
- **`flush()` writes what you created and changed.** Outside `transaction()` call it yourself, or the change is lost
  without an error. At the end of `transaction()` it happens by itself, but an id that the database gives is only
  there after a flush, so flush before you emit an event with it.
- **MikroORM's own `orm.em.transactional()`** inside `transaction()` is a savepoint of it.
- **Migrations are MikroORM's:** `bun --bun mikro-orm migration:create` and `migration:up`.
- **Outbox, files and [audit log](./audit-log.md#other-databases):** the same tables as with Kysely above.

## Sequelize

`@temenosjs/sequelize` connects a [Sequelize](https://sequelize.org) 6 instance to the app. It covers the database
contract only, like the TypeORM plugin, on Postgres for now.

```bash
tmn add sequelize --yes     # on an app created with --database none
```

```ts
// src/app.ts
createApp().use(sequelize(db, { outbox: 'outbox_events' })).use(loanRoutes)
```

- **Everything joins `transaction()` by itself:** models, associations, `findOrCreate()`, `bulkCreate()`, hooks and
  `db.query()`. Pass no `{ transaction }` along; `transaction: null` keeps one query outside.
- **Sequelize's own `db.transaction()`** inside `transaction()` is a savepoint of it. On its own it works as in plain
  Sequelize, where only queries you hand its argument take part, so use `transaction()`.
- **A value the model refuses** (`allowNull`, `validate`) is `400` with the field's name.
- **Migrations** are files in `src/database/migrations`, run by `bun src/database/migrate.ts up` (made by
  `tmn add sequelize`, with Sequelize's own Umzug).
- **Outbox, files and [audit log](./audit-log.md#other-databases):** the same tables as with Kysely above.

## MongoDB

`@temenosjs/mongodb` connects a [MongoDB](https://www.mongodb.com) `Db` to the app. It covers the database
contract only: `transaction()`, `/ready`, duplicate-key errors, the outbox, the files collection and the cron
lock. You write queries with the MongoDB driver and routes with `routes()`; `resource()`, `paginate()`,
`tmn gen resource` and `tmn db` do not apply (MongoDB has no schema to migrate).

```bash
tmn add mongodb --yes     # on an app created with --database none
```

```ts
// src/database/db.ts
import { mongoDatabase } from '@temenosjs/mongodb'
const client = new MongoClient(env.MONGODB_URL)
export const db = mongoDatabase(client.db())
export const books = db.collection<Book>('books')

// src/app.ts
createApp().use(mongodb(db, { outbox: 'outbox_events' })).use(loanRoutes)
```

`mongoDatabase()` adds the open transaction's session to every collection call (`find`, `insertOne`, `aggregate`,
`db.command` and the rest), so a collection made once at the top of a file works in and out of `transaction()`.

How it differs from the SQL databases:

- **Transactions need a replica set** (Atlas has one; locally run `mongod --replSet rs0`). A standalone
  server refuses them. Collections must exist before a transaction first touches them.
- **No savepoints.** A `transaction()` inside another joins it, so its rollback is the outer one's. And
  after an error inside a transaction MongoDB has aborted it: do not catch the error and carry on.
- **Errors:** a duplicate key is `409 DUPLICATE` naming the fields of the index, never the values; a failed
  collection validator is `400`. There are no foreign keys and no not-null constraints.
- **Outbox, files and [audit log](./audit-log.md#other-databases)** are collections (`outbox`, `files`
  and `audit` options), with their indexes created at start.
- **Cron lock:** a document with an expiry in `temenos_locks` (`lockTimeoutMs`, default 10 minutes), so one
  instance runs each occurrence and a crashed one is taken over after the timeout.
- **Login:** see [Better Auth with MongoDB](/guides/better-auth-databases#mongodb).
- Tests: `docker compose up -d mongo` starts a one-node replica set on port 27019; the plugin's tests use
  `TEST_MONGODB_URL` (default `mongodb://localhost:27019/?directConnection=true`).

## Mongoose

`@temenosjs/mongoose` connects a [Mongoose](https://mongoosejs.com) connection to the app. It does what the MongoDB
plugin does, for apps that work with schemas and models.

```bash
tmn add mongoose --yes     # on an app created with --database none
```

```ts
// src/database/db.ts
export const db = createConnection(env.MONGODB_URL)

// src/app.ts
createApp().use(mongoose(db, { outbox: 'outbox_events' })).use(loanRoutes)
```

- **Models join `transaction()` by themselves:** queries, `save()`, `create()`, `insertMany()`, `bulkWrite()`,
  aggregations, cursors and `populate()`. Pass no `session` along. A second connection of the same Mongoose is not
  part of it.
- **The app waits at start** for the connection and for the collections and indexes of your models. An index that
  cannot be made is an error in the log.
- **Errors:** a duplicate key is `409 DUPLICATE`; a document that does not fit its schema, or an id that is not an
  ObjectId, is `400`. Both name the field and never the value.
- **As with [MongoDB](#mongodb):** transactions need a replica set, there are no savepoints, the outbox, files and
  audit log are collections, and the cron lock is a document in `temenos_locks`.
- **An app with `mongoose.model()`** passes the default connection: `export const db = mongoose.connection`.

## DynamoDB

`@temenosjs/dynamodb` connects an Amazon DynamoDB document client to the app. You send the AWS SDK's commands with
`db.send()`, and routes are `routes()` as always.

```bash
tmn add dynamodb --yes     # on an app created with --database none
bun src/database/tables.ts # makes the tables on DynamoDB Local
```

```ts
// src/app.ts
createApp().use(dynamodb(db, { table: 'temenos' })).use(loanRoutes)
```

The table `temenos` is the plugin's own: events, files, the [audit log](./audit-log.md#other-databases) and cron locks
live in it. `temenosTable('temenos')` describes it.

DynamoDB has no transaction that stays open, so this one differs most:

- **The writes inside `transaction()` are sent together at its end,** all or none. Reads inside it do not see them
  yet. Read first, and put what you relied on in a `ConditionExpression`.
- **A condition that is not met fails `transaction()` itself,** not the `db.send()` it belongs to. Catch it there with
  `conditionFailed(error)`.
- **Limits:** at most 100 writes in one transaction, each on another item, with events and audit entries counted.
  `ReturnValues` does not work inside.
- **Errors:** `attribute_not_exists` on a `PutCommand` is `409 DUPLICATE`, and `attribute_exists` in a `ConditionCheck`
  is `409 REFERENCE_ERROR`.
- **Tests:** `testApp(app, { database: 'rollback' })` cannot work here and says so. Use DynamoDB Local and ids of each
  test's own.
- **Not there:** `resource()`, `paginate()`, migrations, and stores for sagas, notifications and a broker's inbox.

The [plugin's page](/reference/plugins/dynamodb) has a full example.

## Test it against Postgres

```bash
docker compose up -d postgres   # Postgres 17 on localhost:15429
```

Tests read `TEST_DATABASE_URL` (default `postgres://temenos:temenos@localhost:15429/temenos_test`) and
skip, with a message, when it is not reachable.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Writes are not rolled back | Used the raw Drizzle client instead of `db` | Import the wrapped `db` everywhere |
| `transaction() needs a database, but no Database provider is installed` | The Drizzle plugin is not added | `app.use(drizzle(db))` in `app.ts`, before the modules |
| `transaction() was called outside a request or job run` | Called at startup or from a script | Call it from a route handler, a service, or a job |
| Inner `db.transaction(async (tx) => …)` writes ignore its rollback when you use `db` inside | `db` follows `transaction()`, not Drizzle's own callback argument | Nest with `transaction()` instead |
| Type of `db` differs from Drizzle's | Wrapped a different object than `drizzle(...)` | Pass the result of `drizzle(...)` straight in |
| `503 DATABASE_TIMEOUT` | A statement ran past `statement_timeout`, or no pooled connection came free in time | Find the slow query (an index, a lock it waits on); for a pool too small, watch `temenos_db_pool_waiting` and raise `max` within the database's `max_connections` |
| `the database connection has no statement timeout` at startup | The client sets none | Set `connection: { statement_timeout }` where the client is made, or on the role (see Pool size and timeouts) |

## Related

- Column helpers (`timestamps`, `softDelete`, `version`, `money`, `encrypted`, `audited`)
- [Audit log](audit-log.md) (`auditTable`, `updateAudited`)
- Plugins (`@temenosjs/drizzle`)
- Request context
- Testing (`temenos/testing`)
