# Shape responses

Declare a `response` schema and Temenos JS does the rest. There is no response envelope: a route
returns the value itself, and lists use `paginated()`.

```ts include=snippets/responses/app.ts#route
```

| Default | What happens |
|---|---|
| Field filtering | Fields that are not in the `response` schema are removed, in objects and lists. A password hash cannot leak by accident |
| ISO dates | Use `t.Date()` in the schema: the handler returns a `Date`, the client receives an ISO 8601 string |
| `201` on POST | A POST answers `201` unless the handler chose a status |
| `204` on DELETE | A DELETE whose handler returns nothing (and chose no status) answers `204` with an empty body |

A status the handler chooses always wins, `200` included. A POST that only checks something (a
validation, a search) can answer `200`:

```ts include=snippets/responses/app.ts#check
```

`status(200, value)` and `status(202, value)` work the same way.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `500` or a validation error on a field with a date | The schema uses `t.String({ format: 'date-time' })` and the handler returns a `Date` | Use `t.Date()` |
| A field is missing from the response | It is not in the `response` schema | Add it to the schema |

## Related

- Validate requests
- Common schemas (`paginated`)
