# Shape responses

Declare a `response` schema and Temenos does the rest. There is no response envelope: a route
returns the value itself, and lists use `paginated()`.

```ts include=snippets/responses/app.ts#route
```

| Default | What happens |
|---|---|
| Field filtering | Fields that are not in the `response` schema are removed, in objects and lists. A password hash cannot leak by accident |
| ISO dates | Use `t.Date()` in the schema: the handler returns a `Date`, the client receives an ISO 8601 string |
| `201` on POST | A POST answers `201` unless the handler chose a status |
| `204` on DELETE | A DELETE whose handler returns nothing answers `204` with an empty body |

`status(202, value)` still works for any other status. A handler cannot force `200` on a POST:
return a different status or move the route to PUT/PATCH.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `500` or a validation error on a field with a date | The schema uses `t.String({ format: 'date-time' })` and the handler returns a `Date` | Use `t.Date()` |
| A field is missing from the response | It is not in the `response` schema | Add it to the schema |

## Related

- Validate requests
- Common schemas (`paginated`)
