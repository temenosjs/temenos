---
'@temenosjs/drizzle': minor
---

`resource(table, options)` generates `GET /`, `GET /:id`, `POST /`, `PATCH /:id` and `DELETE /:id`
for a table, with paging, filters, search, validation, docs and status codes. `access` covers
public, roles, `{ owner }` and per-row checks; `hide`, `filter`, `sort`, `search`, `input` and
`operations` shape the rest. It picks up `softDelete()` and `version()` from the table, fills an
`{ owner }` column from the logged-in user, and returns an Elysia instance you can add routes to —
declaring the same method and path after it replaces the generated one.
