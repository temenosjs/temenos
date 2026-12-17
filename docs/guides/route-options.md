# Route options

Every option a route accepts besides Elysia's own (`body`, `params`, `query`, `response`, `detail`, ...). They go in the last argument of `.get()`, `.post()` and the other methods of a `routes()` module. Each one is described with its default; the guides linked in the table have the whole story.

```ts
routes('/loans', { tag: 'Loans' })
  .post('/', handler, {
    role: 'member',
    rateLimit: { max: 20, per: '1m' },
    timeout: '10s',
    errors: LoanError,
  })
```

## Options

| Option | Type | Default | Effect |
|---|---|---|---|
| `public` | `true` | login required | No login; `user` is not available, use `currentUser()` |
| `role` | one role or a list | any logged-in user | `403 FORBIDDEN` for other users; checked before the body is validated |
| `guard` | a function or a list | none | Runs before validation, after login and `role`: throw to refuse (`404` for a stranger, not `400`) |
| `errors` | an `errors()` object or a list | none | Extra errors documented in the API reference and typed for clients |
| `timeout` | duration (`'10s'`, `500`) | `30s` | `408` when the route runs longer; the open transaction rolls back |
| `cache` | `{ maxAge, vary? }` | none | `Cache-Control`, `Vary`, `ETag` and `304`; GET and HEAD only |
| `rateLimit` | `{ max, per, by? }` or `false` | 300 per minute per IP | Replaces the app budget for this route; `false` exempts it |
| `bodyLimit` | size (`'20mb'`, bytes) | 1 MB | Largest request body for this route |
| `idempotent` | boolean | `true` for POST, else off | Honour the `Idempotency-Key` header |
| `csrf` | `false` | on for cookie logins | Skip the CSRF origin check, for server-to-server callers |
| `webhook` | `verifyWebhook(...)` | none | The request must carry a valid signature; no login and no CSRF check |

A duration is a number of seconds or a string such as `'500ms'`, `'10s'`, `'5m'`, `'2h'` or `'1d'`. A size is a number of bytes or a string such as `'512kb'` or `'1mb'`.

## Module options

`routes(prefix, options)` takes `tag` (OpenAPI tag, default the capitalized prefix), `errors` (documented on every route), `public` (the whole module), `internal` (only other services) and `guard` (checks every route runs before validation).

## What each option adds to the API reference

`role` is written as `x-roles`, `rateLimit` as `x-rate-limit`, `bodyLimit` as `x-body-limit`, `idempotent` as `x-idempotent`, `webhook` as `x-webhook`, and `public` and `webhook` remove the login requirement from the operation. `errors` adds each error response with its exact `code` values, so typed clients know them.

## Details

| Option | Guide |
|---|---|
| `public`, `role`, `guard`, `errors`, `timeout`, `cache` | [Routes](/guides/routes) |
| `rateLimit` | [Rate limiting](/guides/rate-limiting) |
| `bodyLimit` | [Limits](/guides/limits) |
| `idempotent` | [Idempotency keys](/guides/idempotency) |
| `csrf` | [Security](/guides/security) |
| `webhook` | [Webhooks](/guides/webhooks) |

## Related

- [Routes](/guides/routes)
- [Request lifecycle](/guides/request-lifecycle)
- [`resource()`](/guides/resource)
