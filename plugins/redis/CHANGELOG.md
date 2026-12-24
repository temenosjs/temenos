# @temenosjs/redis

## 1.3.2

### Patch Changes

- 1b7fd0b: Faster inserts, queries and cached reads. Drizzle's queries are written in one pass (a request with a query takes 14 to 23% less processor time), Redis commands of requests that arrive together are sent together (with many connections, a cached read answers up to 70% more requests per second), transactions and the request log line cost less, and `@temenosjs/jwt` no longer slows down once it remembers 10,000 tokens.
- Updated dependencies [375edab]
- Updated dependencies [a533176]
- Updated dependencies [7f5e056]
- Updated dependencies [1b7fd0b]
- Updated dependencies [d2942b7]
- Updated dependencies [b450947]
  - temenos@1.16.0

## 1.3.1

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0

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

## 1.2.0

### Minor Changes

- beb88ce: Keeps WebSocket rooms' presence in Redis, so every instance sees who is online (`realtime.online(room)`); entries of a crashed instance expire within a minute.

### Patch Changes

- Updated dependencies [a7f70de]
- Updated dependencies [beb88ce]
- Updated dependencies [9af7b64]
  - temenos@1.8.0

## 1.1.0

### Minor Changes

- a7bd180: Realtime across instances and replay: `redis()` from `@temenosjs/redis` now carries `realtime.publish` messages to the streams of every instance (Redis pub/sub, reconnected on its own). A browser that reconnects gets the messages it missed through `Last-Event-ID` (the last 100 per channel, kept 5 minutes), also on another instance. `RealtimeProvider` gains an optional `recent(channel)`.

### Patch Changes

- Updated dependencies [0be737b]
- Updated dependencies [a7bd180]
- Updated dependencies [a7bd180]
- Updated dependencies [a7bd180]
  - temenos@1.4.0

## 1.0.0

### Major Changes

- Temenos 1.0. The public API is frozen (ADR-096): nothing breaks from 0.3.2, and a breaking change from here on needs a new major version. Moving from 0.3: `bun add temenos@latest` and each `@temenosjs/*` package you use (see Upgrading).

### Patch Changes

- Updated dependencies [0a2ec99]
  - temenos@1.0.0

## 1.0.0-rc.0

### Major Changes

- Release candidate for 1.0. The public API is frozen (ADR-096): no breaking changes from 0.3.2, and from 1.0 on a breaking change needs a new major version. Try it with `bun add temenos@next`.

### Patch Changes

- Updated dependencies
  - temenos@1.0.0-rc.0

## 0.1.4

### Patch Changes

- 98c24c3: npm now links to the docs site: `homepage` points at https://temenosjs.github.io/temenos/ (each plugin at its own page there), and every README links to the matching guide.
- Updated dependencies [956001a]
- Updated dependencies [e5081df]
- Updated dependencies [98c24c3]
  - temenos@0.3.2

## 0.1.3

### Patch Changes

- 3d1a933: The README on npm is the full one, and its links point to the docs site instead of paths that only work in the repository.
- Updated dependencies [83836a7]
- Updated dependencies [3d1a933]
  - temenos@0.3.1

## 0.1.2

### Patch Changes

- Updated dependencies [c7755b8]
- Updated dependencies [ec8055d]
- Updated dependencies [0aec38b]
  - temenos@0.3.0

## 0.1.1

### Patch Changes

- `redis({ optional: true })` with no `REDIS_URL` falls back to an in-memory cache with a warning, as it does when Redis is unreachable. Before, it threw when the app started, which left every request failing.
- 062b536: Faster request path, with no change in behaviour: requests without an `Idempotency-Key` and apps without an auth provider no longer build a promise per request; request logs redact and scrub less work per line; security headers are copied in one step; the logger and plugin registry are kept on the request context instead of a `WeakMap` entry per request. About 14% more requests per second on a GET and 18% on a validated POST over a socket. The Redis and memcached caches now clear each command's timeout timer as soon as the command answers.
- Updated dependencies [062b536]
- Updated dependencies [d134faa]
- Updated dependencies [f62823e]
  - temenos@0.2.0

## 0.1.0

### Minor Changes

- 781b511: First release of Temenos and its official plugins. Before 1.0 a minor release may change behaviour
  or the API; a patch release only fixes.

### Patch Changes

- Updated dependencies [781b511]
  - temenos@0.1.0
