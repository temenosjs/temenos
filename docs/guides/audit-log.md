# Audit log

An audit log answers "who changed this, when, and from where?". Temenos JS writes each entry in the same
transaction as the change it describes, so the log never misses a change that was saved and never lists one
that was rolled back. Since 1.13.

## Quick start

This is for Drizzle. With another client, start at [Other databases](#other-databases).

Add the table to your schema and hand it to the Drizzle plugin:

```ts include=snippets/audit/audit.ts#schema
```

```ts include=snippets/audit/audit.ts#app
```

```bash
tmn db generate && tmn db migrate
```

Then switch it on where data changes. For a [`resource()`](./resource.md) it is one option:

```ts include=snippets/audit/audit.ts#resource
```

A `PATCH /books/7` by a librarian now leaves this entry:

```json
{
  "id": "01941f29-7c00-7a3e-b5a1-6f0c2f7f9d11",
  "action": "books.updated",
  "actorId": "lib-1",
  "apiKeyId": null,
  "target": { "type": "books", "id": "7" },
  "changes": { "title": { "from": "Emma", "to": "Emma (2nd ed.)" } },
  "meta": null,
  "requestId": "k3x9q2a1",
  "ip": "203.0.113.7",
  "tenantId": null,
  "createdAt": "2026-12-22T09:30:00.000Z"
}
```

You never fill in the user, API key, tenant, request id or address: they come from the request.
In a job or a cron `ip` is `null`, and `actorId` is `null` when no user is behind the work.

## Choose how to record

| You write with | Use | Default action |
|---|---|---|
| `resource(table)` | `audit: true` | `books.created`, `books.updated`, `books.deleted` |
| your own service, one table | `insertAudited()`, `updateAudited()`, `deleteAudited()` | the same |
| several tables as one step, or no table at all | `audit.record(action, …)` | the name you give |

**A plain `db.insert()`, `db.update()` or `db.delete()` is not recorded.** Neither is SQL you run by hand.
In a module whose changes must be on record, use one of the three above for every write.

### In your own services

```ts include=snippets/audit/audit.ts#service
```

Each opens a `transaction()`, or joins the open one, and returns the rows as an array. They work on
Postgres, MySQL and SQLite; import them from the same entry point as `drizzle`.

- `updateAudited(table, where, changes)` locks the rows, updates them and writes one entry for each row that
  really changed. It returns `[]` when nothing matched.
- `deleteAudited(table, where)` keeps the values the row had. In a table with `softDelete()` it sets
  `deletedAt` instead of removing the row.
- In a table with `version()`, use `updateVersioned(books, book, changes, { audit: true })`: it raises the version,
  refuses a stale write, and records the change.
- The last argument takes `action` (another name), `meta` (such as a reason) and `hide` (below).
- `where` is required: leaving it `undefined` throws instead of touching every row.
- The table needs a column marked `.primaryKey()`. With a composite key, use `audit.record()`.

Changes to `createdAt`, `updatedAt`, `createdBy`, `updatedBy` and `version` are left out, since the entry
already says who and when.

### A business action

When one step touches several tables, one entry with a good name reads better than three about rows:

```ts include=snippets/audit/audit.ts#record
```

`audit.record(action, options)` takes `target`, `before`, `after`, `hide`, `meta` and `actorId`, all optional. Given
`before` and `after` it stores the fields that differ. Given a list of options it writes one entry for each.
`actorId` names who did it when that is not the logged-in user, such as the member behind a payment webhook.

**Call it inside `transaction()`** when it describes a change. Outside one it is stored at once, on its own.
That is what you want for something that changes no data (an export, a refused login), or for an attempt
that should stay on record even though its transaction rolls back.

<a id="prisma-kysely-and-mongodb"></a>

## Other databases {#other-databases}

`audit.record()`, `audit.list()` and `audit.deleteBefore()` work the same with Prisma, Kysely, TypeORM, MikroORM, Sequelize,
MongoDB, Mongoose and DynamoDB. `resource()` and the
`*Audited()` functions are Drizzle's, so here you record each change yourself.

**1. Add the table.** MongoDB and Mongoose need nothing: the collection and its indexes are created at start. DynamoDB keeps it in
the plugin's own table.

With Prisma, in `prisma/schema.prisma`, then `tmn db generate` and `tmn db migrate`
(for Prisma 7 write the types [as described here](/guides/database#prisma-7)):

```prisma
model AuditLog {
  id         String                @id
  action     String
  actorId    String?               @map("actor_id")
  apiKeyId   String?               @map("api_key_id")
  targetType String?               @map("target_type")
  targetId   String?               @map("target_id")
  changes    Json(storage: jsonb)?
  meta       Json(storage: jsonb)?
  requestId  String?               @map("request_id")
  ip         String?
  tenantId   String?               @map("tenant_id")
  createdAt  DateTime              @map("created_at")

  @@index([targetType, targetId, id], map: "audit_log_target_idx")
  @@index([actorId, id], map: "audit_log_actor_idx")
  @@index([tenantId, id], map: "audit_log_tenant_idx")
  @@index([createdAt], map: "audit_log_created_idx")
  @@map("audit_log")
}
```

With Kysely, TypeORM, MikroORM or Sequelize, in a migration:

```sql
create table audit_log (
  id text primary key, action text not null, actor_id text, api_key_id text,
  target_type text, target_id text, changes jsonb, meta jsonb, request_id text, ip text,
  tenant_id text, created_at timestamptz not null
);
create index on audit_log (target_type, target_id, id);
create index on audit_log (actor_id, id);
create index on audit_log (tenant_id, id);
create index on audit_log (created_at);
```

**2. Name it** in `src/app.ts`:

```ts
createApp().use(prisma(db, { pool, audit: 'audit_log' }))
createApp().use(kysely(db, { audit: 'audit_log' }))
createApp().use(typeorm(db, { audit: 'audit_log' }))
createApp().use(mikroOrm(orm, { audit: 'audit_log' }))
createApp().use(sequelize(db, { audit: 'audit_log' }))
createApp().use(mongodb(db, { audit: 'audit_log' }))
createApp().use(mongoose(db, { audit: 'audit_log' }))
createApp().use(dynamodb(db, { table: 'temenos' }))
```

**3. Record the change** in the transaction that makes it. With Prisma:

```ts
await transaction(async () => {
  const before = await db.orm.public.Book.where({ id }).forUpdate().firstOrThrow()
  const after = await db.orm.public.Book.where({ id }).updateFirst({ title })
  await audit.record('book.renamed', { target: { type: 'book', id }, before, after })
})
```

`forUpdate()` locks the row while you read `before`. Without it, when two people edit the same row at once, the
old value may be one that somebody else has just replaced. Kysely has `.forUpdate()` too, TypeORM
`lock: { mode: 'pessimistic_write' }`, MikroORM `lockMode: LockMode.PESSIMISTIC_WRITE`, Sequelize `lock: true`, and with
Prisma 7 write `select … for update` with `db.$queryRaw`. In MongoDB, with or without Mongoose, the second transaction
fails with a write conflict instead. In DynamoDB, put the old value in the write's condition.

## The user dashboard

With `betterAuth(auth, { dashboard: true })` and an audit table, whatever an administrator does on the
[user dashboard](./user-dashboard.md) is recorded too. There is nothing to switch on.

## Show the history

`audit.list()` reads the log, newest first:

```ts include=snippets/audit/audit.ts#history
```

```http
GET /audit?type=books&id=7

200 { "data": [ … ], "nextCursor": null }
```

| Option | Narrows to |
|---|---|
| `target: { type, id? }` | one thing, or everything of a type |
| `actorId` | what one user did |
| `action` | one action |
| `requestId` | one request: the `requestId` of a log line or an error body |
| `from`, `to` | a period, both ends included |
| `limit` | 1 to 200 entries, 50 by default |
| `cursor` | the page after this `nextCursor` |
| `allTenants` | nothing: every tenant's entries (see below) |

For anything else, query `auditLog` like any Drizzle table.

> **Warning**: the log holds old values of your data. Give the route a `role`, as above.

## What is never stored

Some values must not be copied into a log that is kept for years. The entry then says that the field changed,
and shows `[REDACTED]` for its values:

- `encrypted()` columns
- every field [hidden in your logs](./logging.md): `password`, `token` and the like, route schema fields marked
  `pii: true` or `secret: true`, and `createApp({ logger: { redact } })`
- columns in a resource's `hide`
- names you pass as `hide: ['shelfCode']`

A value your own custom column type encrypts is not recognised: name it in `hide`.

## Tenants

With [`createApp({ tenant })`](./multi-tenancy.md) each entry carries its tenant, and `audit.list()` returns only the
current tenant's entries, so a customer's admin page can use it as it is. With no tenant in the request it
returns entries that have none. An operator's screen across customers passes `allTenants: true`. Only the boolean `true` does that: any other value that is not `false` (the string `'false'` of a query string handed on whole, for example) is refused, so set it in your own code and never from a client's input.

Your own queries on the table are not filtered: add the tenant yourself.

## Keep it for as long as you must

Nothing is deleted by default. A cron keeps the table to the period you promised:

```ts include=snippets/audit/audit.ts#retention
```

It deletes in batches of 500 and resolves how many entries went. Without `allTenants` it touches the current
tenant's entries only, and a cron has no tenant.

## Make it hard to change

Temenos JS only ever adds entries, but the app's database user could still change them. In Postgres, take that
away when the app connects as a role that does not own the tables:

```sql
revoke update, delete, truncate on audit_log from app;
```

`audit.deleteBefore()` then fails for that role, so run the clean-up as the owner. A database administrator
can still change the table. If you must prove that nobody did, copy the entries to storage they cannot write to.

## Test it

In a rollback test the entries go away with the rest:

```ts include=snippets/audit/audit.test.ts#test
```

## Moving from your own audit table

1. Add `auditTable()` next to your table and migrate. If the name `audit_log` is taken, pass another:
   `auditTable('audit_entries')`.
2. Replace your inserts with `audit.record()`, or the write and the insert together with `updateAudited()`.
3. Copy old rows over with SQL if you want one history. `id` must be a version 7 UUID made from the old
   time, because pages are ordered by it.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `audit.record() needs a table to keep the audit log in` | The plugin was not given the table | `drizzle(db, { audit: auditLog })`, or `{ audit: 'audit_log' }` with another client |
| `relation "audit_log" does not exist` | The migration has not run, or the plugin got another name | `tmn db generate`, then `tmn db migrate` |
| A change is missing from the log | It was made with plain `db.update()` | Use `updateAudited()`, or `audit.record()` in the same `transaction()` |
| An entry exists but the change does not | `audit.record()` ran outside the `transaction()` | Move it inside |
| `An audited write needs the db … wrapped with database()` | `drizzle()` got the bare Drizzle client | `database(drizzle({ client, schema }))` |
| Every `ip` is the load balancer's | No trusted proxy is set | `TRUST_PROXY=1` (see [Security](./security.md)) |
| `audit.list()` is empty in a job | The job has no tenant, the entries do | `withTenant(id, …)` or `allTenants: true` |

## Related

- [Column helpers](./columns.md): `audited(users)` keeps the last editor on the row itself
- [`resource()`](./resource.md)
- [Use your database](./database.md): `transaction()`
- [Request context](./request-context.md): where the user, request id and address come from
- [Multi-tenancy](./multi-tenancy.md)
