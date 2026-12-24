# @temenosjs/better-auth

## 1.5.1

### Patch Changes

- 7f5e056: The README and `llms.txt` start with installing the `tmn` command (`bun add -g temenos`), and guides, messages and generated files that run it through `bunx` say `bunx temenos <command>`
- d2942b7: Security fixes and hardening from the second audit (ADR-201). Every app should update.
  
  **Fixes**
  
  - **Routing:** the route is chosen from the path of the request address on plain HTTP and on TLS; a request with a missing, empty or malformed `Host` answers `400 INVALID_HOST`.
  - **Storage:** keys with `.` or `..` parts, a leading slash, a backslash or control characters are refused (`400 INVALID_STORAGE_KEY`) in core and in the Azure, S3 and GCS plugins.
  - **Tenants:** `resource()` filters by tenant on every database, not only with row-level security. A job's tenant can no longer be set through its payload. A realtime room outside a tenant never equals a tenant's room. `audit.list({ allTenants })` takes only `true`.
  - **Requests:** hooks that return a promise are awaited; an `.all()` route no longer lends `public` or other options to a route with its own method; `x-timeout-ms` counts only between services; `transaction()` does not start for a request nobody waits for; the timeout answer carries the usual headers.
  - **Auth:** Better Auth login limits follow the account each route reads and cover more routes; dashboard operators cannot change users who outrank them; an API key with an unreadable expiry is expired; a JWT needs a finite `exp`.
  - **Logs and traces:** values of failed queries stay out of logs, trackers and spans in more cases; more credential names are hidden, and passwords inside addresses.
  - **Outgoing calls:** `http` follows a redirect to another origin without your headers and never with a body. A client made with `http.create({ baseUrl })` refuses a path that leaves its base address (`//host`, `..`), and a full address of another origin is called without the client's own headers.
  - **`tmn`:** `--version`, `--help` and `tmn new` load no project code; a global `tmn` hands over only to the project's own `temenos`; skills from packages outside `@temenosjs/` ask first in more cases.
  - **Generated files:** images no longer hold other services, `.npmrc`, keys or dumps; production Compose gives each service its own database role and passwords for Redis and the broker; Kubernetes gets default-deny NetworkPolicies.
  
  **New**
  
  - `realtime.disconnect({ userId, tenantId? })` ends a user's sockets and streams on every instance. Sockets and streams close when their login expires (`AuthSession.expiresAt`).
  - `@temenosjs/drizzle`: `resource(table, { shared: true })` and `tenant.sharedSchemas`.
  - `@temenosjs/opentelemetry`: `trustIncomingTrace`.
  
  **You may need to change something**
  
  - **Schema per tenant:** `public` is no longer searched after the tenant's schema. For tables every tenant shares, add `tenant: { schema, sharedSchemas: ['public'] }` (the earlier behaviour) or move them to their own schema.
  - **`resource()` on a table with a tenant column and a request with no tenant** now sees no rows; use `shared: true` for a table every tenant shares.
  - **With `SERVICE_SECRET`:** jobs carry a signed tenant and saga replies must be signed. During a rolling upgrade set `JOBS_UNSIGNED_TENANT_UNTIL` and `SAGAS_UNSIGNED_REPLIES_UNTIL` to a time shortly after the deploy, and upgrade workers first.
  - **In production:** a named service does not start without a strong `SERVICE_SECRET`; `oauth()` does not start without `APP_URL` or `baseUrl`; an ops token under 8 characters is refused.
  - **Realtime:** rooms outside a tenant use a new key, so old and new instances do not share them during a rolling deploy. The 101st socket of one user on an instance is refused.
  - **Mail:** several recipients go in an array, not in one comma-separated string.
  - **Tracing:** a `traceparent` from outside is not continued unless `trustIncomingTrace: true`.
  - **Generated production Compose** needs a database password per service, `REDIS_PASSWORD` and the broker password; run `init.sh` once on an existing stack (see the CLI guide). `.dockerignore` now leaves out `*.pem`, `*.key` and similar files: add a `!path` line for one the app needs.
  - **Logs:** a text longer than 16,384 characters is cut in the log.
  - **Raw `format: 'uri'`, `'email'` and similar** refuse very long values (8,192 characters; `email` 320).
- Updated dependencies [375edab]
- Updated dependencies [a533176]
- Updated dependencies [7f5e056]
- Updated dependencies [1b7fd0b]
- Updated dependencies [d2942b7]
- Updated dependencies [b450947]
  - temenos@1.16.0

## 1.5.0

### Minor Changes

- 709dd55: Prisma 8 (ADR-192). `@temenosjs/prisma` takes a client of Prisma 8 as well as 7: `prisma(db, { pool })`, with transactions, clear errors, the outbox, the files table, the audit log and the cron lock. Apps on Prisma 7 change nothing.
  
  `@temenosjs/better-auth/prisma` is new: `prismaAdapter(db)` stores Better Auth's users and sessions through Prisma 8, for which Better Auth has no adapter yet. What Better Auth writes joins `transaction()`.
  
  `tmn add prisma` now sets an app up with Prisma 8. `tmn db generate`, `tmn db migrate`, `tmn db studio` and `tmn add better-auth` look at `prisma.config.ts` and work on both versions.

### Patch Changes

- f761e0f: `tmn add better-auth` works in Prisma and MongoDB apps: it writes `src/auth/auth.ts` with the right adapter and, for Prisma, adds Better Auth's models to `prisma/schema.prisma`.
- f761e0f: Better Auth with Prisma and MongoDB has a guide. Two fixes for MongoDB: a collection call that passes `session: undefined`, as Better Auth's adapter does, now joins the open `transaction()`; and the user dashboard finds a user by a MongoDB id.
- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- f8034bb: The framework is called Temenos JS now, in the docs, READMEs, `llms.txt`, the AI kit and the messages of `tmn` (ADR-193). Packages, commands, imports, and the names of alerts, metrics and message headers stay the same, so there is nothing to change in an app.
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

## 1.4.0

### Minor Changes

- 54e1b05: The audit log works with Prisma, Kysely and MongoDB (ADR-166): `prisma(db, { audit: 'audit_log' })`, and the same option on `kysely()` and `mongodb()`. `audit.record()` takes `actorId` for something the logged-in user did not do.
  
  The user dashboard of `@temenosjs/better-auth` records what administrators do in the audit log, if the app has one (ADR-167): changes to users with the old and new role or ban, sessions ended, downloads, and signing in as a user. Names, emails and other personal data are left out.
  
  Fixed: a value that writes itself as JSON, such as a Prisma `Decimal` or a MongoDB `ObjectId`, shows as its text in log lines and audit entries, not as its inner fields.
- 9e92619: The user dashboard has new sign-in pages (ADR-165). They look like the rest of the dashboard and cover what your Better Auth config has: passkeys, a code or link by mail, two-factor by app, mail or backup code, a trusted device, and "Forgot password?" with its own page for a new one.
  
  Fixed: the link in "Send password reset mail" ended on an error page unless the app built its own address from the token.
  
  Both dashboards bring their own font (Inter), so they look the same on every computer, and the text of buttons, labels and rows sits in the middle.
  
  The page Authentication shows how many people use each method and the settings for sign-up, passwords and sessions. A user's page shows when they were last seen.

### Patch Changes

- b24128c: The tables of the job dashboard and the user dashboard have a border all around, so they stand apart from what is beside them.
- b24128c: The job dashboard shows whether failures are getting worse: how many jobs finished and failed in each half hour of the last day (ADR-164).
  
  - New in `temenos`: `background.history({ job, hours })`, for a page of your own. Queue plugins offer it with the optional `JobInspector.history`; pg-boss, BullMQ and jobs run from memory have it, SQS and RabbitMQ do not.
  - `@temenosjs/bullmq`: workers now keep two small counts a minute for each job name in Redis, for a day.
  - A new overview: the last day as a chart, failures grouped by what went wrong with one button to run a whole group again, and a line for every job with its day, how much went well and what it has in the queue.
  - The board fits a laptop screen and shows more of each error; the buttons of a list stay in sight when the table is wider than the screen; crons and the page of a job show their last day.
  - In both dashboards, messages appear at the bottom right, where they cover no button.
- Updated dependencies [54e1b05]
- Updated dependencies [b24128c]
  - temenos@1.14.0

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
