# `resource()`

CRUD for one table in one call. It is a shortcut for simple tables, not the centre of the
framework — when a rule outgrows `access`, write the module with `routes()` instead, or run
`tmn eject` to turn a resource into the plain routes and service it stands for.

`tmn gen resource books` writes a module like the one below: the table, the `resource()` call, a test,
and the `.use()` in `src/app.ts`.

```ts include=snippets/resource/resource.ts#routes
```

That generates five routes under `/guide_res_books` — the table's name, unless you pass `prefix`:

| Route | Does | Answers |
|---|---|---|
| `GET /` | paged list with filters, sort and search | `200` with `{ data, meta }` |
| `GET /:id` | one row | `200`, or `404` |
| `POST /` | create | `201` with the row |
| `PATCH /:id` | update | `200`, `404`, or `409 STALE_VERSION` |
| `DELETE /:id` | delete | `204`, or `404` |

The table drives everything else:

- `...timestamps()` → `createdAt` and `updatedAt` are set for you and never accepted as input.
- `...softDelete()` → `DELETE` sets `deletedAt` instead of removing the row, and the list hides it.
- `...version()` → the `PATCH` body must carry the `version` the client read, and the write goes
  through `updateVersioned()`: an edit made from a copy someone else has changed since gets
  `409 STALE_VERSION` instead of overwriting their change. A `PATCH` without `version` is `400`.
  With your own `input.update` that has no `version` field, the stored version is used, which only
  guards against a write in the same moment.

```ts include=snippets/resource/resource.ts#schema
```

## Options

| Option | Does |
|---|---|
| `access` | Who may use each operation (below). Anything unlisted needs a logged-in user |
| `hide` | Columns kept out of every response **and** out of the inputs |
| `filter`, `sort`, `search`, `range` | What a client may ask for, exactly as `listQuery()` takes them |
| `input` | Replaces the create/update schemas derived from the table |
| `operations` | Which of the five to generate |
| `audit` | `true` writes an [audit entry](audit-log.md) for every create, update and delete, in the same transaction |
| `shared` | In an app with tenants: `true` says every tenant shares this table on purpose, so its rows are not filtered by tenant (below) |
| `prefix`, `tag` | URL prefix and OpenAPI tag |

## Tenants

In an app with `createApp({ tenant })`, a resource keeps tenants apart on every database, whether or not
row-level security stands behind it:

- A table with a tenant column (named `tenant_id`) is filtered by the request's tenant: lists, views, updates and
  deletes reach only that tenant's rows, and another tenant's row is a 404. A created row gets the request's
  tenant; the column is never an input.
- A request with no tenant gets an empty list, 404 for a row and `400 TENANT_REQUIRED` for a create.
- A table without a tenant column is refused for a request that has a tenant, unless you pass `shared: true`
  (reference data every tenant may read and change through this resource) or the app keeps each tenant in a
  schema of its own.

Other columns are ordinary inputs: anyone who may create or update can set a column such as `role`. `hide`
it or give your own `input` when clients must not write it. See [multi-tenancy](multi-tenancy.md).

## `access`

| Value | Means |
|---|---|
| `'public'` | No login |
| `'auth'` | Any logged-in user (the default) |
| `'admin'` or `['admin', 'member']` | Those roles, else `403` |
| `{ owner: 'ownerId' }` | Only rows whose column holds the user's id |
| `(user, row) => boolean` | Your own check against the row |

`{ owner }` does two things: it filters the list in the database, so a user never sees — or counts
— anyone else's rows, and it refuses `403` on a row that is not theirs. **The owner column is
filled from the logged-in user**, so it is never an input and a client cannot claim someone else's
row.

A function runs on `view`, `update` and `delete` with the stored row, **before anything is
written**; returning `false` is a `403` and changes nothing. A row that does not exist is a `404`
first, so a rule never has to handle a missing row. An `{ owner }` column the table does not have
is refused at startup.

A **function cannot be used on `list` or `create`**: a list is paginated in the database, so rows
cannot be checked one by one without breaking the count. `resource()` says so at startup. Use
`{ owner }`, a role, or write that route with `routes()`.

## Adding and replacing routes

`resource()` returns a normal Elysia instance, so you can add routes to it — and **declaring the
same method and path after it replaces the generated one**:

```ts
export const bookRoutes = resource(books, { … })
  .post('/:id/retire', ({ params }) => bookService.retire(params.id), { params: IdParam })
  .get('/', ({ query }) => bookService.browse(query))   // replaces the generated list
```

## What is not typed

Two things are looser than a hand-written `routes()` module, both because the schemas are derived
from a generic table (ADR-031):

- The **request body** of `POST` and `PATCH` types as `unknown` in a typed client. It is still
  validated at run time against the table's own schema.
- The **query** types `page`, `limit`, `sort`, `search`, `from` and `to`, but `filter` values are
  not typed per column. An invalid value is still a `400 VALIDATION_FAILED`.

Responses, path parameters and every route you add yourself are fully typed.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `resource() needs a primary key` | The table has none | Add one, or use `routes()` |
| `access.list cannot be a function` | A per-row check on a paginated list | Use `{ owner: 'column' }` or a role |
| `400` on `PATCH`, `version` is required | The table has `version()` | Send the `version` from the row you read |
| `409 STALE_VERSION` on `PATCH` | The row changed since the client read it | Read it again and retry with the new `version` |
| `403` on your own row | The owner column is not the one in `access` | Point `{ owner }` at the column holding the user id |
| A client sends the owner column and it is ignored | That is deliberate | The server fills it from the logged-in user |
| `500`, the log says `has no tenant column` | A tenant app serves a table without `tenant_id` through `resource()` | Add the column, or pass `shared: true` when every tenant shares the table |
| An empty list where rows exist | The table has a tenant column and the request has no tenant (or another one) | Send the request as the tenant; `shared: true` if the table is not per tenant |
| `404` on a route you expected | `operations` left it out | Add it, or drop `operations` |

## Related

- Routes (`routes()`), for anything a resource cannot express
- List routes (`fromTable`, `listQuery`, `paginate`)
- Column helpers (`timestamps`, `softDelete`, `version`)
