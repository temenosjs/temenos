# Rate limiting

Every route has a request budget, so a forgotten limit cannot leave the API open to guessing or
hammering. The default is **300 requests per minute per client address**; change it for the app, or
for one route.

```ts include=snippets/rate-limit/rate-limit.ts#app
```

## What is counted

- The app budget (`security.rateLimit`) counts a client across **all** routes together.
- A route's `rateLimit: { max, per, by?, algorithm? }` **replaces** the app budget for that route
  and counts on its own: a login route with 5 per 15 minutes is separate from everything else the
  client does.
- `rateLimit: false` on a route exempts it; `security: { rateLimit: false }` turns the default off.
- Counted **before** the login check and body validation, so a `401` or `400` still uses budget.

`by` says who is counted:

| `by` | Counts | Without one |
|---|---|---|
| `'ip'` (default) | the client address | |
| `'user'` | the logged-in user, whatever address they come from | the address |
| `'apiKey'` | the API key the request was made with (`@temenosjs/api-keys`) | the address |
| `'tenant'` | the request's tenant (`createApp({ tenant })`), all its users and keys together | the address |
| a function | the name it returns, such as the email a login is for | left out of this limit when it returns `null` |

## Several limits, and budgets per plan

Give a list and every limit applies; a request over any of them is refused. A function as `max`
decides the budget per request, so a tenant or an API key gets the budget of its plan:

```ts include=snippets/rate-limit/quotas.ts#quotas
```

- The limits are checked **in order**, and a request refused by one is not counted by the ones
  after it. Put the per-address limit first, so one noisy client does not use up its tenant's
  budget.
- The `RateLimit-*` headers describe the limit with the fewest requests left.
- `max` may return `Infinity` (no limit for this request) or `0` (refuse it). It and `by` may be
  `async`; cache a plan you read from the database (`cache.wrap`), since they run on every request.
- OpenAPI shows each limit; a function `max` is left out and a function `by` shows as `custom`.

## Logins and password resets

A login needs two limits: one address trying many accounts, and many addresses trying one
account. Count the second by the account in the body:

```ts include=snippets/rate-limit/quotas.ts#login
```

`body` is the parsed body before it is validated, and only there when the route declares `body`.
Write the function on its own, typed with `RateLimitRequest`, as above: a function written inline
in the route options stops TypeScript from typing the handler's `body`.

With Better Auth this is done for you: `@temenosjs/better-auth` limits its sign-in, sign-up,
password reset, verification mail, two-factor and one-time code routes to 10 a minute per address
and 5 per 10 minutes per account. Change it with
`betterAuth(auth, { rateLimit: { perAddress: { max, per }, perAccount: { max, per } } })`, or
`rateLimit: false` to leave them on the app budget.

## Fixed or sliding windows

`algorithm: 'fixed'` (default) counts in windows of `per`: the budget refills when the window ends.
A client can send the whole budget just before the end and again just after, so twice `max` in a
short time. `algorithm: 'sliding'` also counts the previous window, in proportion to how much of it
is still inside the last `per`, which smooths that out. Use it for budgets that are a promise, such
as a plan's quota.

Across instances, sliding windows need a cache that can read a counter back: `@temenosjs/redis`
and `@temenosjs/memcached` can. With one that cannot, the app logs it once and counts in fixed
windows.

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

When `createApp` does not set it, the `TRUST_PROXY` environment variable does (`true`, `false` or a
number), so the deployment can decide. `tmn gen infra --target k8s` and `--target helm` set
`TRUST_PROXY=1` on the service behind the ingress.

Set it only when a proxy really is in front: without one, a client can write its own
`X-Forwarded-For` and pick its address. Two checks catch a missing setting:

- In production, the first request that arrives with `X-Forwarded-For` while `trustProxy` is off
  logs a warning.
- `tmn doctor` warns when the project has deployment files (`infra/`, `fly.toml`, `render.yaml`,
  ...) and neither the app nor those files set it.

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
| `500` from a route with a function `max` or `by` | it returned something other than a whole number (`max`) or a string (`by`) | Return a count, `Infinity`, a string or `null` |
| `by` function sees `body` as `undefined` | the route declares no `body` | Add a `body` schema to the route |
| Tests fail with `429` | More than 300 calls in a minute on one app | `security: { rateLimit: false }` in the test app |
