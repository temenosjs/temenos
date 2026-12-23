# Multi-tenancy

One app and one database can serve several customers (tenants) whose data must never mix. Temenos JS finds the
tenant of each request, and the database plugin makes Postgres enforce the separation, so a forgotten `where`
cannot leak another tenant's rows.

## Find the tenant

```ts
import { createApp, tenantFromHeader } from 'temenos'

export const app = createApp({ tenant: tenantFromHeader('x-tenant-id') })
```

| Resolver | The tenant is |
|---|---|
| `tenantFromHeader(name = 'x-tenant-id')` | a request header |
| `tenantFromPath(prefix)` | `acme` in `/orgs/acme/books` (with `tenantFromPath('/orgs')`) |
| `tenantFromSubdomain({ base })` | `acme` in `acme.library.example.com` (with `base: 'library.example.com'`) |
| `tenantFromUser(field = 'tenantId')` | a field of the logged-in user |
| your own function | `(request, user) => string \| null`, sync or async |

A tenant id is letters, digits, `_` and `-`, up to 64 characters; anything else is `400 INVALID_TENANT`. A request
with no tenant carries on without one. `currentTenant()` answers the tenant (or `null`) anywhere in the request,
`requireTenant()` answers it or throws `400 TENANT_REQUIRED`, and `withTenant('acme', fn)` runs a job or a script as
a tenant.

Anything a header says is the client's word: with `tenantFromHeader`, add a guard that checks the user belongs
to that tenant, or use `tenantFromUser` / `tenantFromSubdomain` behind your own login.

## Row-level security (Postgres)

Every table of tenant data gets a `tenantId()` column and a `tenantPolicy()`:

```ts
import { tenantId, tenantPolicy } from '@temenosjs/drizzle/columns'

export const loans = pgTable(
  'loans',
  { id: serial('id').primaryKey(), tenantId: tenantId(), bookId: integer('book_id').notNull() },
  () => [tenantPolicy()],
).enableRLS()
```

```ts
app.use(drizzle(db, { tenant: { rls: true } }))
```

`tmn db generate` writes the table, `ENABLE ROW LEVEL SECURITY` and the policy. At the start of every tenant's
`transaction()` the plugin sets `app.tenant_id` for that transaction only; the policy shows and accepts only rows
whose `tenant_id` matches it, and the column fills itself on insert, so your code never writes it.

Three things to get right:

- **Run tenant queries inside `transaction()`.** The setting lives in the transaction. A query outside one, or a
  request with no tenant, matches no row (and an insert fails): the failure is empty, never someone else's data.
- **Connect as a role that does not own the tables.** A table's owner and any superuser skip row-level
  security. Run migrations as the owner and give the app's role `select, insert, update, delete`. When the app
  starts as a superuser, as a role with `BYPASSRLS`, or as the owner of a table whose row-level security is not
  forced, it writes an error to the log that says so: treat that line as a failed deployment.
- **Put the tenant in keys that span tables.** A unique index on `email` alone tells one tenant that another has
  that address, and a foreign key can point at another tenant's row. Use `unique(tenant_id, email)` and foreign
  keys that include `tenant_id`.
- Reads that need every tenant's rows (a platform report) use a separate connection or role on purpose.

A nested `transaction()` (a savepoint) keeps its transaction's tenant. One that runs for another tenant, such as
`withTenant('zed', () => transaction(...))` inside a request of `acme`, sees `zed`'s rows for its own length and
`acme`'s again after it. That is also why `testApp(app, { database: 'rollback' })` applies each request's tenant,
although every request runs inside the test's one transaction. A savepoint with no tenant runs
with none, never with the tenant around it.

## Schema per tenant

```ts
app.use(drizzle(db, { tenant: { schema: (id) => `t_${id}` } }))
```

Each tenant's transaction runs with `search_path` set to that schema and to nothing else, so the same table
names resolve to the tenant's own tables. Creating a tenant's schema and running migrations in it is yours to do
(for example in an onboarding job). The schema is checked in every transaction: a tenant with no schema, or whose
schema was dropped, gets an error, and so does a query for a table the tenant's schema does not have. Neither
reads another tenant's data or a table of the same name in `public`. The name must be a plain identifier of at
most 63 bytes (Postgres cuts a longer one short, which could give two tenants one schema). Both options can be
used together.

- **A transaction with no tenant** (a request without one, a `cron`) resolves no table names at all, so a query
  for a tenant table fails there instead of reaching `public`.
- **Tables every tenant shares** (a list of tenants, reference data, the outbox, files and audit tables when you
  use them) live in a schema you name:

  ```ts
  app.use(drizzle(db, { tenant: { schema: (id) => `t_${id}`, sharedSchemas: ['shared'] } }))
  ```

  Shared schemas are searched after the tenant's own, and alone when there is no tenant. `sharedSchemas:
  ['public']` gives what versions before this one did. Keep no tenant tables in a shared schema: a table missing
  from a tenant's schema would be found there, by every tenant. Tables declared with Drizzle's `pgSchema('shared')`
  carry their schema in every query and need no entry. Extensions that add types or operators (`citext`,
  `pg_trgm`) are found only when their schema is shared.
- **Queries outside `transaction()`** are not covered: the plugin sets the path per transaction, so a query that
  runs without one uses the connection's own `search_path` (usually `public`). With row-level security such a
  query shows no rows; with schema per tenant it reads whatever table of that name the default path has. Run
  tenant queries in `transaction()`, and run the tenant migrations only inside tenant schemas so that no tenant
  table exists in `public`. On a tenant's first transaction the plugin compares the names and logs an error
  that lists tables found in both places.

**Upgrading.** An app that relied on `public` being searched after the tenant's schema now gets "relation does
not exist" for those tables, and one line in the log that names this option. Add `sharedSchemas: ['public']`
to keep the old behaviour, or move the shared tables to a schema of their own.

## `resource()` and tenants

`resource()` keeps tenants apart itself, on Postgres, MySQL and SQLite, with or without row-level security:

- A table with a tenant column (a column named `tenant_id`: `tenantId()` on Postgres, a text column of that name
  on MySQL and SQLite) is filtered by `currentTenant()`. A list, a view, an update and a delete reach only the
  tenant's own rows (another tenant's row is a 404), and a created row gets the request's tenant. The column is
  never taken from the client.
- A request with no tenant finds nothing in such a table: an empty list, 404 for a row, and
  `400 TENANT_REQUIRED` for a create.
- A table **without** a tenant column is refused for a request that has a tenant (a 500, and the log says why),
  because every tenant would read and change the same rows. When that is what you want (reference data such as
  genres), say so: `resource(genres, { shared: true })`. With schema per tenant the schema keeps tenants apart,
  so tables need no tenant column there.
- Each request of a tenant runs in a `transaction()`, so row-level security and schema per tenant apply as well.

This covers `resource()` only. Routes you write yourself are yours to scope.

## What each database plugin does

Row-level security and schema per tenant are Postgres only, and only `@temenosjs/drizzle` sets them up. On
MySQL and SQLite with `@temenosjs/drizzle`, `resource()` filters by tenant as above; every other query is
yours: add `where(eq(table.tenantId, requireTenant()))` to each read, update and delete, and set the column
on each insert.

The other database plugins (`@temenosjs/prisma`, `@temenosjs/kysely`, `@temenosjs/typeorm`,
`@temenosjs/mikro-orm`, `@temenosjs/sequelize`, `@temenosjs/mongoose`, `@temenosjs/mongodb`,
`@temenosjs/dynamodb`) have no tenant handling for your own tables: they do not set a tenant on the
connection, add no filter and fill no column. With them the app must do all of it: put the tenant in every
query's filter and in every row it writes (`requireTenant()` gives a 400 when a request has none), include it in
unique keys, and, on Postgres, set the setting your policies read at the start of each transaction yourself if
you want row-level security behind your code. The framework's own tables in those plugins (the outbox, the
audit log) do record and filter by tenant.

## Organizations as tenants

When people sign up and join organizations (a library consortium's branches, a team), the organization in the URL
is the tenant, and a guard lets in its members only:

```ts
import { createApp, requireMembership, routes, t, tenantFromPath } from 'temenos'

export const app = createApp({ tenant: tenantFromPath('/orgs') })

export const bookRoutes = routes('/orgs/:org/books', {
  guard: requireMembership((user, org) => memberService.isMember(user.id, org)),
}).post('/', ({ body }) => bookService.add(body), { body: NewBook })
```

`requireMembership(check)` answers `401` to a visitor and `404 NOT_FOUND` to anyone who is not a member, or to a
path with no organization, the same answer as for an organization that does not exist, so a stranger cannot find
out which exist. It is a [guard](./routes.md#guards): it runs before the body is validated, so a stranger never
gets a `400` that describes the route. `check` is your own lookup; with row-level security on, run it in
`transaction()` like any other tenant query, or read a membership table that has no tenant policy.

With Better Auth's `organization()` plugin, its organization `slug` makes a readable path segment and its `member`
table answers `check`. Invitations have a catch: listing your own invitations from the client always needs a
verified email, and accepting, rejecting or opening one by id needs one too when invitation ids are not Better
Auth's default random ones (serial ids, your own `generateId`) or when you set
`requireEmailVerificationOnInvitation: true`. With `emailAndPassword` and no verification mail set up, nobody is
ever verified, so invited users get `403`. Send the verification mail (`emailVerification.sendVerificationEmail`,
with [Mail](./mail.md)) before you rely on invitations.

## Audit log

Entries of the [audit log](./audit-log.md) carry the tenant they were made in, and `audit.list()` returns only the
current tenant's.

## Events and jobs

Work that runs later runs for the same tenant as the request that started it:

- A listener (`on`) runs in the tenant its event was emitted in, whether the event is delivered at once,
  from the outbox after a commit, or by a retry.
- A job added with `queue.add` runs in the tenant it was added in. The queue stores the tenant with the
  payload (under the key `$temenosTenant`); the handler gets the payload as you gave it, and
  `t.queue.scheduled(job)` shows `tenantId` beside it in tests. Only the caller's context decides the
  tenant: the keys `$temenosTenant`, `$temenosPayload` and `$temenosSig` are removed from a payload
  before it is stored, and a stored tenant that is not a valid tenant id fails the job. With
  `SERVICE_SECRET` set the tenant is signed together with the job's name and the payload
  (`$temenosSig`), and a job whose tenant is not signed, or signed for something else, fails
  without running (the log says `job refused`). A job with no tenant needs no signature and runs
  with none. See [jobs](jobs.md#the-tenant-of-a-job) for upgrading with jobs already in the queue.
- A `cron` runs for no tenant: loop over your tenants with `withTenant(id, fn)` when it should touch each.

The outbox keeps the tenant in a `tenant_id` column. `outboxTable()` has it from `@temenosjs/drizzle`
1.3 on: run `tmn db generate` and `tmn db migrate` after you upgrade. Until the column exists, events are
still stored and delivered, with no tenant, and the app logs one warning. With Kysely or Prisma add the
column yourself (`alter table outbox_events add column tenant_id text`).

## Across services

In a [system of services](./microservices.md#the-tenant-travels-too) the tenant goes with every
`service()` call and every event and command, signed with `SERVICE_SECRET`: the other service works
for the same tenant without resolving it again. Behind the gateway, only the gateway needs
`createApp({ tenant })`.
