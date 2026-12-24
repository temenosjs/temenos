# Rate limiting

Every route has a request budget, so a forgotten limit cannot leave the API open to guessing or
hammering. The default is **300 requests per minute per client address**; change it for the app, or
for one route.

```ts include=snippets/rate-limit/rate-limit.ts#app
```

## What is counted

- The app budget (`security.rateLimit`) counts a client across **all** routes together.
- A route's `rateLimit: { max, per, by?, algorithm?, cost? }` **replaces** the app budget for that
  route and counts on its own: a login route with 5 per 15 minutes is separate from everything else
  the client does. An app limit with `always: true` still counts there (see below).
- A request to a path with no route (`404`) counts against the app budget, so probing for paths is
  limited too.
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

### Quotas that no route escapes

A route's own `rateLimit` replaces the app's limits, so a tenant quota set only on the app would
not count on a route with a budget of its own. Mark it `always: true` and it counts on every route
(`rateLimit: false` on a route still exempts it, for probes and webhooks):

```ts include=snippets/rate-limit/production.ts#always
```

## Requests in flight

A budget per minute does not stop one client from keeping the server busy with many slow requests
at the same moment. `{ concurrent: n, by? }` caps the requests one client has running at once;
past it the answer is `429 CONCURRENCY_LIMITED` with `Retry-After: 1`, and the place is given back
when the response has been sent. Put it in the same list as budgets, on the app or a route:

```ts include=snippets/rate-limit/production.ts#concurrent
```

`concurrent` may be a function (a plan's cap). It is counted in each process: with three instances,
a client can have three times `concurrent` in flight.

## Costly requests

`cost` says how many units of the budget one request uses (default 1), so an export of every row or
an AI call can count for more than a lookup:

```ts include=snippets/rate-limit/production.ts#cost
```

A request whose cost is more than what is left is refused, and its cost is still counted. With a
shared cache the cost is added in one step where the plugin can (`@temenosjs/redis`,
`@temenosjs/memcached`), otherwise one unit at a time.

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
request would then look like it comes from the balancer, so tell Temenos JS how many proxies sit in
front:

| Value | Address used |
|---|---|
| `false` (default) | The connection |
| `true` or `1` | The **last** `X-Forwarded-For` entry, which the proxy itself wrote |
| `n` | The entry `n` places from the right, for `n` proxies in a row |

Counting from the right is deliberate: anything left of it was supplied by the client.

An IPv6 address is counted by its first 64 bits (its `/64`): one connection is given that whole block, so counted address by address a single client would never reach a limit. `currentRequest().ip` and the logs still show the full address.

When `createApp` does not set it, the `TRUST_PROXY` environment variable does (`true`, `false` or a
number), so the deployment can decide. `tmn gen infra --target k8s` and `--target helm` set
`TRUST_PROXY=1` on the service behind the ingress.

Set it only when a proxy really is in front: without one, a client can write its own
`X-Forwarded-For` and pick its address. Two checks catch a missing setting:

- In production, the first request that arrives with `X-Forwarded-For` while `trustProxy` is off
  logs a warning.
- `tmn doctor` warns when the project has deployment files (`infra/`, `fly.toml`, `render.yaml`,
  ...) and neither the app nor those files set it.

## When Redis is down

`security.rateLimitFallback` decides what happens while the shared cache fails:

| Value | While the cache fails |
|---|---|
| `'memory'` (default) | Counts in this process until the cache answers, so each instance still holds the full budget |
| `'allow'` | Lets requests through uncounted |
| `'refuse'` | Answers `503 RATE_LIMIT_UNAVAILABLE` with `Retry-After: 5` |

The failure is logged at most once a minute and counted on `/metrics`.

## On `/metrics`

- `temenos_rate_limited_total{route, limit}`: requests refused, by route (`(no route)` for a `404`)
  and by what refused them (`ip`, `user`, `apiKey`, `tenant`, `custom` or `concurrent`). A sudden
  rise on one route is an attack or a client stuck in a loop.
- `temenos_rate_limit_store_errors_total`: times the shared cache failed and the fallback was used.

## What it does not do

A flood from many addresses (a DDoS) has to be stopped before it reaches the app: at a CDN, a WAF
or the load balancer. Rate limiting is for clients the app can tell apart. WebSocket messages have
their own `messageLimit` on the route ([WebSockets](websockets.md)).

## Good to know

- The counters live in this process's memory, so two instances each allow the full budget (in production the app logs this once, and `tmn doctor` warns). Install
  `@temenosjs/redis` (see [cache](cache.md)) and they count in Redis, one budget across instances.
- In memory at most 100,000 counters are kept. A counter that still runs is never dropped to make
  room, so nobody can reset a limit by sending many other names. While the table is full, clients
  that have no counter yet share a fixed set of counters until others end: some of them are refused
  sooner than their own budget would, and the app logs it once. A limit counted `by` something the
  client chooses, such as the email of a login, gets there when someone sends many different
  values: give such a route a second limit by address
  (`rateLimit: [{ max: 20, per: '1m' }, { max: 5, per: '1h', by }]`).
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
| A route skips the tenant quota | The route's own `rateLimit` replaces the app's | `always: true` on the app's quota |
| `429 CONCURRENCY_LIMITED` | The client has `concurrent` requests running | Raise `concurrent`, or make the slow route a job |
| `503 RATE_LIMIT_UNAVAILABLE` | The cache is down and `rateLimitFallback` is `'refuse'` | Fix the cache, or use `'memory'` |
