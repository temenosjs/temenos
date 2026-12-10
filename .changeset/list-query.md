---
'temenos': minor
---

`listQuery(item, { filter, sort, search, range })` in `temenos/schemas`: the query parameters of a
list route, allowlisted and typed from the item schema. `?filter[field]=value` is folded into the
nested object the schema declares, and `page`/`limit` are optional for clients while keeping their
defaults.
