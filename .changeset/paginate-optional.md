---
'@temenosjs/drizzle': patch
---

`paginate`'s options accept an explicit `undefined` for `filter`, `sort`, `search` and `range`, and
`PaginateOptions` now documents `filter` and `sort` alongside the rest. `fromTable`'s `TableSchema`
type is exported for code that needs to name what it returns.
