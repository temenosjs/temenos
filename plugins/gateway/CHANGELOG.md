# @temenosjs/gateway

## 1.3.0

### Minor Changes

- 52644b4: Rate limits for SaaS apps (ADR-152). `rateLimit` now counts `by: 'apiKey'` or `by: 'tenant'` (or a function returning a name, such as the email a login is for), takes `max` as a function for per-plan budgets, accepts a list of limits that all apply (checked in order; a refused request is not counted by the later ones), and offers `algorithm: 'sliding'` so a client cannot send twice the budget across a window edge. Sliding windows read the previous window with the new optional `Cache.count` (memory, `@temenosjs/redis` and `@temenosjs/memcached` have it; `cache.count(key)` is public). `@temenosjs/better-auth` now limits its sign-in, sign-up, password reset and code routes to 10 a minute per address and 5 per 10 minutes per account (`betterAuth(auth, { rateLimit })` to change, `false` to turn off). `trustProxy` defaults to the `TRUST_PROXY` environment variable; production logs a warning when `X-Forwarded-For` arrives while it is off, `tmn doctor` warns when deployment files do not set it, and `tmn gen infra --target k8s|helm` sets `TRUST_PROXY=1` on the service behind the ingress. Also: app limits with `always: true` count on routes with their own `rateLimit`; requests to unknown paths (404) count against the app budget; `{ concurrent, by }` caps requests in flight (`429 CONCURRENCY_LIMITED`); `cost` makes a request use several units (new optional `Cache.incrementBy`); `rateLimitFallback` decides what happens when the shared cache fails, and now defaults to counting in memory instead of letting requests through; `/metrics` shows `temenos_rate_limited_total{route,limit}` and `temenos_rate_limit_store_errors_total`; `@temenosjs/gateway` accepts a list of limits.

### Patch Changes

- Updated dependencies [a7a4d80]
- Updated dependencies [2e9c29e]
- Updated dependencies [52644b4]
- Updated dependencies [203c930]
- Updated dependencies [f65cf5a]
- Updated dependencies [248351b]
  - temenos@1.12.0

## 1.2.1

### Patch Changes

- d889f5b: Security fixes from a review of auth, tenants and the gateway (ADR-146):
  
  - An API key's scopes now hold behind a gateway and across `service()` calls. Before, the next service saw the user without the key, so `requireScope()` there let a key with fewer scopes through. The service token now carries the key's prefix, id, tenant, scopes and `data`, and `currentApiKey()` answers in the next service too.
  - `@temenosjs/oauth`: the `redirect` of a login link could leave the site through a tab, newline or backslash (`/%09/evil.example`), since a browser drops those from a URL. Such targets now land on `/`.
  - `@temenosjs/gateway` (`auth: 'verify'`) no longer passes the `x-api-key` header on, and builds the outgoing request from its parts, so no credential header can reach the services.
  - A service answers `404` to calls through a gateway on its health, readiness and metrics routes, whatever their configured path (the gateway only knew the default paths).
  - `@temenosjs/jwt`: a token without a `sub` logs nobody in (it was a user with id `''`); a `secret` shorter than 32 bytes logs a warning.
  - `@temenosjs/api-keys`: a record whose user has no id logs nobody in.
  - Idempotency keys are kept per user and tenant, so the same person in two workspaces never gets the other's stored answer.
- Updated dependencies [b4cc838]
- Updated dependencies [b8982d3]
- Updated dependencies [ea98ea5]
- Updated dependencies [d889f5b]
  - temenos@1.11.0

## 1.2.0

### Minor Changes

- a7bd180: WebSockets with the route rules, and live connections through the gateway. A `.ws()` route on a `routes()` module now runs its handlers as the user and tenant who connected (so `currentUser()`, the database and `realtime.publish` work), checks each message against `body` and answers bad messages and thrown errors with an `{ error }` frame, limits messages per socket (`messageLimit`, default 100 per 10 s), forwards realtime `channels`, refuses cross-site upgrades that ride a login cookie, honours `public` and `rateLimit`, and is closed at shutdown. `@temenosjs/gateway` passes event streams on as they arrive and joins WebSockets to the service's own socket route; `socketForwarder()` in `temenos/services` does the same for any app.

### Patch Changes

- Updated dependencies [0be737b]
- Updated dependencies [a7bd180]
- Updated dependencies [a7bd180]
- Updated dependencies [a7bd180]
  - temenos@1.4.0

## 1.1.0

### Minor Changes

- 6b60e77: Testing a system and the gateway (ADR-117). `temenos/testing`: `testSystem({ catalog, loans, … })` runs several services in one process (their `service()` clients reach each other by name, through real timeouts, retries, breakers and signed tokens; one memory broker; retries wait milliseconds) with `system.faults` (`down`, `slow`, `failing`, `brokerDown`, `duplicate`, `outOfOrder`, `heal`); `fakeService<App>(name)`, a typed fake of another service; `runSaga(t, Saga, input, { faults })`; `memoryBroker()` gains `redeliver`, `hold` and `release`. `temenos/services`: `forwarder(name)` passes outside requests on to a service, and `SystemApp`/`SystemClient` type one client over a whole system. New plugin `@temenosjs/gateway`: one public entry point that routes by prefix, checks the user once and passes it on (internal routes stay closed), rate-limits and merges every service's API reference. Fixed: login, CSRF, rate limit, body limit, idempotency and validation options were not found for routes made with `.all()`.

### Patch Changes

- Updated dependencies [4afdafb]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [467fd22]
  - temenos@1.2.0
