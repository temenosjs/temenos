# @temenosjs/drizzle

## 1.6.0

### Minor Changes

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

### Patch Changes

- a533176: Security fixes from the attack test against the OWASP lists (ADR-197).
  
  - **A short `Host` header no longer changes which route answers.** With a `Host` of one to three characters, the first part of the path was skipped when the route was looked up. Every app should update.
  - **A handler that returns a promise without `async` is always awaited,** so its failure gets the standard error answer, headers and log line.
  - **Query values stay out of logs, error trackers and spans** when a database query fails.
  - **Gateway: `health`, `ready`, `metrics`, `heap` and `internal` stay closed behind doubled slashes and encoded names.**
  - **Messages: with `SERVICE_SECRET` set, a message that names a user without a valid signature goes to the dead-letter queue.** Read model replay runs each message in its tenant.
  - **The site's `/api` route (`apiProxy`) writes `X-Forwarded-Host` itself** and takes the visitor's own only from a trusted proxy (`TRUST_PROXY` on the site). A site behind a proxy that changes `Host` needs `TRUST_PROXY`, or the site in `cors.origins`.
  - **Calls between services do not follow redirects.**
  - **Drizzle tenants:** a tenant without a schema is an error instead of reading `public`; schema names over 63 bytes are refused; `resource()` applies the tenant and never takes `tenantId` from the client; the app logs an error at start when its database role skips row-level security.
  - **`audit.record({ hide })` covers `meta` and nested values.** Idempotency keys are kept per path.
  - **`tmn gen infra`: service images no longer take `infra/helm/secrets` or `infra/k8s/secrets`.** If you built service images of a system with filled-in `.env` files there, run `tmn gen infra` again, rebuild, delete the old images and rotate those secrets. Credentials known only from `.env.example` go in the Secret; the development Compose file binds its ports to `127.0.0.1`.
  - **`tmn`:** `tmn remove` refuses a lock file whose skill names are not plain names; `tmn dlq` and `tmn sagas` strip terminal control characters; a `tmn mcp` tool refuses a value that starts with a dash (it was read as a flag); smaller hardening.
- 1b7fd0b: Faster inserts, queries and cached reads. Drizzle's queries are written in one pass (a request with a query takes 14 to 23% less processor time), Redis commands of requests that arrive together are sent together (with many connections, a cached read answers up to 70% more requests per second), transactions and the request log line cost less, and `@temenosjs/jwt` no longer slows down once it remembers 10,000 tokens.
- Updated dependencies [375edab]
- Updated dependencies [a533176]
- Updated dependencies [7f5e056]
- Updated dependencies [1b7fd0b]
- Updated dependencies [d2942b7]
- Updated dependencies [b450947]
  - temenos@1.16.0

## 1.5.0

### Minor Changes

- af9560a: The log now says what makes an app slow (ADR-191). On by default, at `warn`: a query over 500 ms, a request that runs the same query 10 times or more (N+1), and an event loop blocked for 200 ms or longer, with the request or job that did it. Values never appear in a logged statement. Change or turn off with `createApp({ logger: { queries, blockedMs } })`. Every database plugin reports its queries; for a client of your own there is `queryStarted()`. New on `/metrics`: `temenos_db_query_duration_seconds`, `temenos_db_slow_queries_total`, `temenos_db_repeated_queries_total`, `temenos_event_loop_delay_seconds` and `temenos_event_loop_blocked_total`, with dashboard panels and two alerts.
  
  `cache.wrap()` computes a missing key once per instance, however many callers ask at that moment, and a `cache.delete()` during that computation is no longer undone by it.
  
  To find a memory leak: `createApp({ ops: { heap: true } })` with `HEAP_TOKEN` serves `/heap` (live objects by type) and `/heap/snapshot` (for Chrome's DevTools). Off by default, and never reachable through `apiProxy()` or `@temenosjs/gateway`.
  
  New guide: a production checklist, with backups, indexes and rolling back a deploy.

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- f8034bb: The framework is called Temenos JS now, in the docs, READMEs, `llms.txt`, the AI kit and the messages of `tmn` (ADR-193). Packages, commands, imports, and the names of alerts, metrics and message headers stay the same, so there is nothing to change in an app.
- 75fc54a: Each plugin now names the major versions of its underlying package that it was tested with, and `tmn doctor` warns about one outside them (`plugin-packages`), because Bun installs it without a word (npm refuses): `mongodb` 6 to 8 (8 is new and passes), `prisma` 7 and 8, `kysely` 0.28 and 0.29, `mysql2` 3, `@libsql/client` 0.10 to 0.18, `nodemailer` 7 to 11, `amqplib` 2.2 and later 2.x. `amqplib` before 2.2 was accepted but never worked properly: the plugin could not reconnect, or never connected.
  
  The docs of `@temenosjs/posthog` now say that `refreshSeconds` below 5 has no effect with `POSTHOG_SECRET_KEY` and `posthog-node` 6.12 or later.
  
  `@temenosjs/opentelemetry` also accepts version 0.303 of the OpenTelemetry exporters.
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

- 2a0c6eb: Audit log: who changed what, when and from where, saved in the same transaction as the change (ADR-158). Add `auditTable()` to the schema and pass it to `drizzle(db, { audit: auditLog })` (Postgres, MySQL, SQLite). Then `resource(books, { audit: true })` records every create, update and delete; `insertAudited`, `updateAudited` and `deleteAudited` do it for writes in your own services (`updateVersioned(…, { audit: true })` in a table with `version()`); and `audit.record('loan.returned', { target, before, after, meta })` from `temenos` records a business action. The user, API key, tenant, request id and client address are filled in. `encrypted()` columns and every field hidden in the logs are stored as `[REDACTED]`. `audit.list()` reads the history a page at a time within the current tenant, and `audit.deleteBefore()` trims it. Database plugins can offer the same through `DatabaseProvider.audit`, checked by `auditStoreContract`.
- dd3c652: A job dashboard: see, retry and cancel jobs, crons and failed messages in the browser (ADR-160).
  
  - New plugin `@temenosjs/jobs-dashboard`: `tmn add jobs-dashboard`, then open `/admin/jobs`: an overview, lists with search, columns and bulk actions, a board, crons in words, a page for each job, quick actions with Ctrl K, light and dark, on a phone too. Apps need no frontend build. It is closed until you say who may open it, with `password` or `allow`. Payloads are redacted like the logs.
  - New in `temenos`: `background`, the functions the dashboard is built on (`jobs`, `list`, `get`, `retry`, `remove`, `runCron`, `messages`, `retryMessage`, `discardMessage`), for an admin page or script of your own.
  - **`@temenosjs/bullmq`: a cron run that throws is now retried** (3 tries), as the guide always said and as pg-boss does. Finished cron runs no longer pile up in Redis: the last 20 finished and 1000 failed runs of each cron are kept, those started by hand too.
  - Jobs run from memory: the last 100 that failed for good are kept and counted in `temenos_jobs_failed`.
  - Queue and database plugins can offer `QueueProvider.inspect` and `OutboxStore.deadLetters`; both are optional, and the official plugins that can do so have them.
- c611d13: Notifications: one `notify(user, LoanDue, data)` shows it in the app, emails it, texts it and pushes it to the person's devices, following what each person chose (ADR-159).
  
  - `defineNotification()` says what it is and where it goes; `notifications({ types, users })` turns it on and adds the routes for a bell icon, a live stream, a settings page and push devices.
  - `notify(..., { key })` sends it once per person, however often the code runs. Inside `transaction()` it is dropped on a rollback. Each email, text and push is retried on its own.
  - `@temenosjs/drizzle`: `notificationTables()` for the schema and `drizzle(db, { notifications: schema })`, for Postgres, MySQL and SQLite. Needs a migration when you use it.
  - New plugins: `@temenosjs/web-push` (browsers; no account) and `@temenosjs/fcm` (iOS, Android and browsers through Firebase), behind a new `Push` contract.
  - Tests: `t.push.sent`.
- 08d73dd: Requests no longer hang while Redis is down, and the outbox cleans up after itself (ADR-155).
  
  - `@temenosjs/bullmq`: `queue.add` waits up to `timeout` (new option, default 2000 ms) for Redis and then throws, instead of holding the request until Redis is back. A job refused this way is not sent later, so trying again adds it once. The plugin opens one more Redis connection per instance.
  - `transaction()` waits a second at most for the jobs added inside it to reach the queue, whatever the queue plugin. They are in the outbox, which hands them over once the queue answers.
  - **Delivered rows are now deleted from the outbox table after 7 days.** Set `createApp({ outbox: { keep: '30d' } })` for another time, or `keep: false` to keep every row as before. Events still waiting and dead letters are never deleted. Needs the new version of the database plugin too; no migration.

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

## 1.3.1

### Patch Changes

- 5d98965: List routes are faster again (ADR-144). `listQuery()`'s `page` and `limit` defaults are applied by Temenos with one check each instead of Elysia's walk of the whole query (a list route in process: about 70 to 33 µs); the API reference still shows them. On Postgres, `paginate()` and `resource()` lists map the rows of a reused query without Drizzle's per-column lookups. The copy Elysia makes of a response after encoding no longer checks union members one by one where every member is copied as it is (dates, nullable columns). Same output; over Postgres a filtered list went from about 5k to 6.3k-7.3k requests a second on one core, and the app spends 15-25% less CPU per list request.
- a79480b: Faster list routes (ADR-143). `paginate()` and `resource()` lists on Postgres build their query once per shape (filters, search, range, owner, sort) and reuse it with each request's values, and count the total only when the page is full. Responses with dates (`t.Date()`, every `fromTable()` timestamp) are encoded along the paths that hold one instead of TypeBox's full walk, with the same output. Over Postgres, `GET /books` went from about 4k to about 6k requests a second on one core.
- Updated dependencies [5d98965]
- Updated dependencies [a79480b]
- Updated dependencies [720b377]
  - temenos@1.10.0

## 1.3.0

### Minor Changes

- 022cc01: Database and queue figures, and database timeouts (ADR-132):
  
  - `/metrics` shows how long transactions wait for a connection (`temenos_db_transaction_wait_seconds`, any driver), open transactions, database timeouts, and the pool's busy, idle and waiting connections where the driver counts them (node-postgres, Neon, mysql2; Kysely given `kysely(db, { pool })`).
  - A statement past its statement timeout, or a wait for a connection that timed out, answers `503 DATABASE_TIMEOUT` with `Retry-After: 1` instead of a 500.
  - New apps get `max: 10`, `statement_timeout: 30 s` and `idle_in_transaction_session_timeout: 60 s` in `src/database/db.ts`. In production the Drizzle plugin warns once when the connection has no statement timeout.
  - `/metrics` shows each job queue: `temenos_jobs_waiting`, `_delayed`, `_active`, `_failed` per `queue` (BullMQ, pg-boss, SQS, RabbitMQ, and memory), plus job runs and run time.
  - New alerts (pool exhausted, connection waits, timeouts, jobs piling up, late or failing) and dashboard rows; `temenos/ops/prometheus/temenos-rules.yaml` is the alert rules as a Kubernetes `PrometheusRule`.
- 9f13508: Production hardening (ADR-130):
  
  - Listeners (`on`) and jobs (`queue.add`) run in the tenant they were emitted or added in. The outbox stores it in a new `tenant_id` column: `outboxTable()` has it, so run `tmn db generate` and `tmn db migrate` after upgrading (Kysely and Prisma: `alter table outbox_events add column tenant_id text`). Until then events are delivered as before, with no tenant, and one warning.
  - `createApp({ service: { maxMessageSize } })`, default 1 MB: a larger broker message throws at `emit`/`send` instead of being refused by the broker on every retry.
  - Any variable can come from a file: `NAME_FILE=/run/secrets/name` (Docker and Kubernetes secrets), for `defineEnv` variables and the framework's own (`SERVICE_SECRET`, `DATABASE_URL`, …).
  - `/ready` counts a health check that takes over 2 s as failing, and `/metrics` leaves out figures that take over 2 s, so neither hangs while the database does.
  - Logs and `http_requests_total` count the status of a returned `Response` or `status()`, not 200.
  - The package ships a Grafana dashboard, Prometheus alert rules and a k6 load test in `temenos/ops/`.

### Patch Changes

- Updated dependencies [a63186d]
- Updated dependencies [15f0553]
- Updated dependencies [c380886]
- Updated dependencies [e0f1120]
- Updated dependencies [022cc01]
- Updated dependencies [9f13508]
  - temenos@1.6.0

## 1.2.1

### Patch Changes

- 12034f1: Fixes from building a real app on Temenos.
  
  - `@temenosjs/drizzle`: a nested `transaction()` and each request of a rollback test now run with their own tenant, so row-level security and schema per tenant apply there too.
  - Every export has a `default` condition, so drizzle-kit can load `@temenosjs/drizzle/columns`.
  - Dependency minimums are at least 14 days old, so apps that refuse fresh releases (`minimumReleaseAge`) can install Temenos.
  - An app can listen, or be tested again, after `testApp().stop()`: its plugins, crons, jobs and broker subscriptions start again.
  - New `guard` route and module option: checks that run before validation, so a stranger gets your `404`, not a `400`.
  - New `tenantFromPath('/orgs')` and `requireMembership(check)` for organizations as tenants.
  - `testApp(app, { auth: 'real' })` keeps the app's own login, and `t.serve()` puts the test app on a real port (rolled back too in rollback mode).
  - `temenos.config.ts` takes `database`, the folder with `drizzle.config.ts` in a monorepo; `tmn doctor` and `tmn db` work there.
  - `tmn gen module` no longer puts the module's API shapes into `src/database/schema.ts`; `tmn db generate` stops and prints the line to add when a module's table is not exported there.
  - The Better Auth template and docs say to pass `admin({ defaultRole: 'member' })`.
- 12034f1: A nested `transaction()` of another tenant now applies that tenant for its own length and puts the outer one back after it, so `withTenant()` inside a request and `testApp(app, { database: 'rollback' })` keep row-level security and schema per tenant.
- Updated dependencies [12034f1]
- Updated dependencies [50b3fcb]
  - temenos@1.5.0

## 1.2.0

### Minor Changes

- 6b60e77: Sagas (ADR-114). `defineSaga(name, { input, timeout }).step(name, { run, undo, waitFor, failOn, retries })` runs steps across services in order and undoes the finished ones in reverse when a step fails for good or the saga times out. Results are typed (`ctx.results`, `undo`'s argument); each step runs in a transaction with the saga's progress; a `waitFor` step finds its reply through the step's request id, or `match`. With `sagaTable()` from `@temenosjs/drizzle` (`drizzle(db, { sagas })`, Postgres, MySQL, SQLite) a saga resumes on another instance after a crash. New `tmn sagas list | show | retry`. `memorySagaStore()` in `temenos/testing`, `sagaStoreContract()` in `temenos/testing/contracts`.
- 467fd22: Ordering keys and lag metrics for events between services (ADR-112). `event(name, schema, { version: 1, ordered: true })` keeps the messages of one key (the first `id`/`…Id` field, or `ordered: 'memberId'`) in order: each service handles them one at a time, a retry holds back only its key, and a message that could not be published holds back the later ones of its key. `/metrics` adds `temenos_outbox_pending` and `temenos_outbox_lag_seconds` (drizzle outbox tables), and `temenos_consumer_pending` and `temenos_consumer_lag_seconds` per topic. The Postgres broker adds a `key` column on start; NATS publishes keyed messages to `events.<topic>.k<nn>` and gains the `orderedPartitions` option (default 8).

### Patch Changes

- Updated dependencies [4afdafb]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [467fd22]
  - temenos@1.2.0

## 1.1.0

### Minor Changes

- 43d6ea9: `inboxTable()` (Postgres, MySQL and SQLite) and `drizzle(db, { inbox })`: a message from a broker is recorded in the same transaction as its listener's writes, so a message delivered twice runs once (ADR-108).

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

## 0.2.2

### Patch Changes

- 98c24c3: npm now links to the docs site: `homepage` points at https://temenosjs.github.io/temenos/ (each plugin at its own page there), and every README links to the matching guide.
- Updated dependencies [956001a]
- Updated dependencies [e5081df]
- Updated dependencies [98c24c3]
  - temenos@0.3.2

## 0.2.1

### Patch Changes

- Updated dependencies [c7755b8]
- Updated dependencies [ec8055d]
- Updated dependencies [0aec38b]
  - temenos@0.3.0

## 0.2.0

### Minor Changes

- `resource()` on a table with `version()`: the `PATCH` body requires the `version` the client read, and an edit made from a stale copy answers `409 STALE_VERSION`. Before, the version just loaded from the database was used, so concurrent edits from different requests overwrote each other. `tmn eject` writes the same.

### Patch Changes

- 827eb1d: Row-level security now fails closed on a reused pooled connection too. After a tenant's transaction, Postgres leaves `app.tenant_id` as `''` on that connection, and a request without a tenant could insert and read rows as tenant `''`. `tenantId()` and `tenantPolicy()` now treat `''` as no tenant. Run `tmn db generate` to get a migration with the new column default and policy.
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
