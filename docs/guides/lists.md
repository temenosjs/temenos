# List routes

A list route is the same three pieces every time: a schema for the row, a query schema for what a
client may ask, and one call that runs it.

```ts include=snippets/lists/lists.ts#route
```

```json
GET /books?page=2&limit=10&filter[year]=1925&sort=-title&search=woolf

{ "data": [ … ],
  "meta": { "page": 2, "limit": 10, "total": 37, "totalPages": 4 } }
```

## `fromTable(table, options)`

The row schema follows your Drizzle table instead of being written twice.

```ts include=snippets/lists/lists.ts#schemas
```

| Option | Does |
|---|---|
| `mode` | `'select'` (default) describes a row as returned; `'insert'` / `'update'` describe what a client may send |
| `omit` | Columns to leave out — `['id', 'createdAt', 'updatedAt']` on a create input |
| `overrides` | Replaces a column's schema with rules the database does not know (`Email`, `Phone`) |

In `'insert'` mode, columns with a database default become optional, so a client need not send
`available` or `createdAt`.

Columns built with `customType` — including `encrypted()` — are described as strings when they are
stored as text. Give any other custom column an `overrides` entry, or it is accepted as anything.

## `listQuery(item, options)`

Declares what a client is allowed to ask for. Nothing is open by default: with no options you get
`?page=` and `?limit=` only.

| Option | Adds | Example |
|---|---|---|
| `filter: ['year']` | `?filter[field]=value`, typed from `item` | `?filter[year]=1925` |
| `sort: ['title']` | `?sort=field` / `?sort=-field` | `?sort=-title` |
| `search: ['title', 'author']` | `?search=` across those columns | `?search=woolf` |
| `range: 'createdAt'` | `?from=` and `?to=` on that date column | `?from=2026-01-01` |

`page` and `limit` are optional for the client and still default to 1 and 20; `limit` is capped at
100. A filter value of the wrong type is a `400 VALIDATION_FAILED`, and `?sort=` outside the list is
rejected too, because the allowed values are part of the schema.

A **filter field that is not on the list is ignored**, like any unknown input field — so
`?filter[title]=Emma` on the route above returns the unfiltered list, not an error. Allowlist every
field you want a client to filter by.

## `paginate(table, query, options)`

Runs exactly what `listQuery` accepted. Give it the same lists — the pattern above keeps them in one
`as const` object, so they cannot drift apart.

| Option | Does |
|---|---|
| `where` | Your own condition, `and`-ed with everything else (the current user's rows, a tenant) |
| `filter`, `sort`, `search`, `range` | The same lists you gave `listQuery` |

With `response: paginated(Row)` on the route, give `paginate` the row type,
`paginate<typeof books.$inferSelect>(books, query, options)`: untyped rows end in a long type error
on the handler that does not name `paginate`.

Rows marked by `softDelete()` are left out without being asked. The total comes from one
`count(*)` with the same conditions, so `meta.total` matches the filters the client sent.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| A filter has no effect | The field is not in `listQuery`'s `filter` list | Add it to the shared `as const` object |
| `400` on `?sort=` | The field is not in the `sort` list | Add it, or use one of the documented values |
| Deleted rows appear | The table has no `softDelete()` | Add `...softDelete()`, or filter in `where` |
| `?search=` matches nothing | `search` was given to `listQuery` but not to `paginate` | Pass the same options object to both |
| A custom column accepts anything | drizzle-typebox cannot see into `customType` | Add an `overrides` entry |

## Related

- `resource()`, which wires all three together for a whole table
- Column helpers (`timestamps`, `softDelete`)
- Database (`database()`, `transaction()`)
- Validation and common schemas
