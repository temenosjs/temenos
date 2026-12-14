---
'@temenosjs/drizzle': minor
---

`fromTable(table, { mode, omit, overrides })` builds a schema from a Drizzle table (via
drizzle-typebox, with Elysia's TypeBox so dates validate the same way), and
`paginate(table, query, options)` runs what `listQuery` accepted — filters, sort, search, date range
and paging — hiding `softDelete()` rows and returning the `paginated()` body.
