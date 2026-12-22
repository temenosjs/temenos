# @temenosjs/better-auth

## 1.3.0

### Minor Changes

- 251ea14: A user dashboard for apps with Better Auth, served by the app itself (ADR-162).
  
  `betterAuth(auth, { dashboard: true })` serves a page at `/admin/users` to search, edit, ban, sign out and delete users, change roles, see sessions, sign-in methods and organizations, and show your own data about a user. The list has table, board and list views, filters, columns you can move, resize and hide, CSV export, actions on several users and undo. It is built from your Better Auth config: your additional fields, sign-in methods and plugins appear on their own. `tmn better-auth admin <email> [--create]` makes the first administrator. See the [user dashboard guide](https://temenosjs.github.io/temenos/guides/user-dashboard).
  
  Off unless you switch it on: an app that does not set `dashboard` behaves as before.

### Patch Changes

- Updated dependencies [2a0c6eb]
- Updated dependencies [3a557f5]
- Updated dependencies [dd3c652]
- Updated dependencies [c611d13]
- Updated dependencies [5fd9193]
- Updated dependencies [08d73dd]
- Updated dependencies [b8d9ba2]
- Updated dependencies [251ea14]
  - temenos@1.13.0

## 1.2.0

### Minor Changes

- a7a4d80: Fixes from Pageloom's 1.10.0 report (ADR-154).
  
  - `@temenosjs/better-auth`: Better Auth's rate limits no longer trust the `X-Forwarded-For` a client sends. The plugin hands Better Auth the address Temenos works out (`TRUST_PROXY`), so a made-up header no longer gets a fresh limit on each request, and padded headers no longer put real users in one shared bucket. New `rateLimitStorage()` for Better Auth's `rateLimit.customStorage` keeps its counters in the app's cache, shared by every instance.
  - `queue.add` inside `transaction()`, with an outbox table, is now part of the transaction: the job is stored with the data, queued after the commit, retried until the queue takes it, and dropped on rollback. A queue that is down right after a commit no longer loses the job.
- 52644b4: Rate limits for SaaS apps (ADR-152). `rateLimit` now counts `by: 'apiKey'` or `by: 'tenant'` (or a function returning a name, such as the email a login is for), takes `max` as a function for per-plan budgets, accepts a list of limits that all apply (checked in order; a refused request is not counted by the later ones), and offers `algorithm: 'sliding'` so a client cannot send twice the budget across a window edge. Sliding windows read the previous window with the new optional `Cache.count` (memory, `@temenosjs/redis` and `@temenosjs/memcached` have it; `cache.count(key)` is public). `@temenosjs/better-auth` now limits its sign-in, sign-up, password reset and code routes to 10 a minute per address and 5 per 10 minutes per account (`betterAuth(auth, { rateLimit })` to change, `false` to turn off). `trustProxy` defaults to the `TRUST_PROXY` environment variable; production logs a warning when `X-Forwarded-For` arrives while it is off, `tmn doctor` warns when deployment files do not set it, and `tmn gen infra --target k8s|helm` sets `TRUST_PROXY=1` on the service behind the ingress. Also: app limits with `always: true` count on routes with their own `rateLimit`; requests to unknown paths (404) count against the app budget; `{ concurrent, by }` caps requests in flight (`429 CONCURRENCY_LIMITED`); `cost` makes a request use several units (new optional `Cache.incrementBy`); `rateLimitFallback` decides what happens when the shared cache fails, and now defaults to counting in memory instead of letting requests through; `/metrics` shows `temenos_rate_limited_total{route,limit}` and `temenos_rate_limit_store_errors_total`; `@temenosjs/gateway` accepts a list of limits.

### Patch Changes

- Updated dependencies [a7a4d80]
- Updated dependencies [2e9c29e]
- Updated dependencies [52644b4]
- Updated dependencies [203c930]
- Updated dependencies [f65cf5a]
- Updated dependencies [248351b]
  - temenos@1.12.0

## 1.1.0

### Minor Changes

- 509cbb4: Better Auth's routes in the API reference. A plugin can add to the app's OpenAPI document with the new `definePlugin({ openapi })` hook (ADR-107); what the app documents wins. `@temenosjs/better-auth` uses it: turn on Better Auth's `openAPI()` plugin and `/docs` lists its sign-up, sign-in, session and plugin routes under the `Auth` tag, with their request bodies and responses, instead of one `GET /api/auth/*`. `tmn new --auth better-auth` turns it on.

### Patch Changes

- Updated dependencies [509cbb4]
- Updated dependencies [088e1bb]
- Updated dependencies [f1d69b4]
- Updated dependencies [4ba9169]
- Updated dependencies [87f1253]
- Updated dependencies [43d6ea9]
- Updated dependencies [088e1bb]
- Updated dependencies [2a0f935]
- Updated dependencies [90fc998]
- Updated dependencies [fc8fb4a]
  - temenos@1.1.0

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
