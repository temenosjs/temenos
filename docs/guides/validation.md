# Validate requests

Every route that declares a `body`, `query` or `params` schema is validated before your handler runs.
Temenos JS adds four defaults so you do not have to:

| Default | What happens |
|---|---|
| Strip unknown fields | Fields not in the schema never reach the handler, including nested ones |
| Coerce | `query` and `params` numbers, booleans and repeated params (`?tag=a&tag=b`) arrive typed |
| Trim | Text is trimmed before it is validated, in the body, `query` and `params` |
| One error format | Invalid requests get a `400` that lists every failing field |

```ts include=snippets/validation/app.ts#route
```

## The error response

```json
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "Validation failed",
  "code": "VALIDATION_FAILED",
  "requestId": "k3j9x0a1",
  "fields": [
    { "path": "name", "message": "Must be at least 3 characters" },
    { "path": "tags.0.id", "message": "Must be a number" }
  ]
}
```

`path` is the dotted path to the field (`items.0.qty`); a missing body is reported on `body`. Cross-field
rules written with `refine()` appear in the same list. Zod schemas get the same shape.

## Keep spaces in a field

Set `trim: false` on a string to keep it exactly as sent. Fields marked `secret: true` are never
trimmed either. Use this for passwords and tokens.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| A password with a leading space is rejected at login | Another field of the same value was trimmed on signup | Mark both with `trim: false` |
| A number constraint failure reports only one field | A constraint on a coerced number (`t.Numeric({ minimum: 1 })`) fails on the first field only | Fix that field and resend |
| A client's typed errors show status `422` | The client types come from Elysia, the server answers `400` | Check `error.value.code` at runtime instead of the status type |

## Related

- Common schemas (`Email`, `Phone`, `refine`)
- Errors and the `requestId` field in error bodies
