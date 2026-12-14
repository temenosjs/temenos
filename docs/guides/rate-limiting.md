# Rate limiting

Every route has a request budget, so a forgotten limit cannot leave the API open to guessing or
hammering. The default is **300 requests per minute per client address**; change it for the app, or
for one route.

```ts include=snippets/rate-limit/rate-limit.ts#app
```

## What is counted

- The app budget (`security.rateLimit`) counts a client across **all** routes together.
- A route's `rateLimit: { max, per, by? }` **replaces** the app budget for that route and counts on
  its own: a login route with 5 per 15 minutes is separate from everything else the client does.
- `rateLimit: false` on a route exempts it; `security: { rateLimit: false }` turns the default off.
- `by: 'ip'` (default) counts the client address. `by: 'user'` counts the logged-in user whatever
  address they come from, and falls back to the address for a visitor.
- Counted **before** the login check and body validation, so a `401` or `400` still uses budget.
- Fixed windows: the budget refills when `per` has passed since the client's first request.

## What the client sees

Every response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds).
Past the budget the answer is `429` with `code: 'RATE_LIMITED'` and a `Retry-After` header. The
route's limit is also written into the OpenAPI operation as `x-rate-limit`.

## `trustProxy`

The client address is the connection's by default, and `X-Forwarded-For` is **ignored**, because
anyone can type that header and would use it to dodge the limit. Behind a load balancer every
request would then look like it comes from the balancer, so tell Temenos how many proxies sit in
front:

| Value | Address used |
|---|---|
| `false` (default) | The connection |
| `true` or `1` | The **last** `X-Forwarded-For` entry, which the proxy itself wrote |
| `n` | The entry `n` places from the right, for `n` proxies in a row |

Counting from the right is deliberate: anything left of it was supplied by the client.

## Good to know

- The counters live in this process's memory, so two instances each allow the full budget (in production the app logs this once, and `tmn doctor` warns). Install
  `@temenosjs/redis` (see [cache](cache.md)) and they count in Redis, one budget across instances. A
  Redis that is down lets requests through.
- A request to a path with no route (`404`) is not counted.
- In your own tests, an app that makes more than 300 calls in a minute needs
  `security: { rateLimit: false }`.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Everyone gets `429` at once behind a load balancer | All requests share the balancer's address | Set `trustProxy` |
| Limit never triggers, `X-Forwarded-For` varies | `trustProxy` is off, so the header is ignored (this is the safe default) | Nothing; or set `trustProxy` if you do have a proxy |
| `max must be a whole number` at startup | `max` is 0, negative or fractional | Use `1` or more |
| Tests fail with `429` | More than 300 calls in a minute on one app | `security: { rateLimit: false }` in the test app |
