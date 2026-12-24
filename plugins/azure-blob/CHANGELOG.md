# @temenosjs/azure-blob

## 1.0.2

### Patch Changes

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

## 1.0.1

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

## 0.2.1

### Patch Changes

- 98c24c3: npm now links to the docs site: `homepage` points at https://temenosjs.github.io/temenos/ (each plugin at its own page there), and every README links to the matching guide.
- Updated dependencies [956001a]
- Updated dependencies [e5081df]
- Updated dependencies [98c24c3]
  - temenos@0.3.2

## 0.2.0

### Minor Changes

- c7755b8: The 1.0 API review (design/API-REVIEW.md, ADR-096).
  
  Breaking:
  - `@temenosjs/mongodb`: `database()` is now `mongoDatabase()`, so it is no longer confused with `database` from `temenos`. Change `import { database } from '@temenosjs/mongodb'` to `import { mongoDatabase } from '@temenosjs/mongodb'`.
  - `WebhookGuard` has only `provider`. Its `check` and `release` were internal. A guard can only come from `verifyWebhook()`.
  - Helpers that were exported only for tests are removed: `sasUrl` and `sharedKey` (azure-blob), `encodePath` and `signedUrl` (gcs), `retryDelayMs` and `TIERS` (rabbitmq), `retryDelayMs` and `queueName` (sqs), `kyselyClassifier`, `prismaClassifier` and `mongoClassifier`.
  
  Added:
  - `verifyWebhook(provider, () => secret)`: a secret read on the first delivery, for plugins that learn it when they start. Stripe and Razorpay use it instead of building a guard by hand.
  - The types `Static`, `JobRetryOptions`, `MailAddressing`, `MailMessage`, `DatabaseOptions`, `HttpClient` and `CircuitState` from `temenos`, and `Prompter` from `temenos/cli`. `http.create()` now returns `HttpClient` instead of `any`.
  - `cache.set`, `cache.wrap` and `cache.increment` take `ttl` as a `Duration` (`'10m'`), as do `storage.signedUrl` and `storage.presignUpload` for `expiresIn`, and `realtime.stream` for `heartbeat`. Numbers still mean seconds.
  - The `Flags` and `Realtime` provider contracts are marked experimental until a provider package ships.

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
