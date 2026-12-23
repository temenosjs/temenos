# @temenosjs/prisma

## 1.4.0

### Minor Changes

- 709dd55: Prisma 8 (ADR-192). `@temenosjs/prisma` takes a client of Prisma 8 as well as 7: `prisma(db, { pool })`, with transactions, clear errors, the outbox, the files table, the audit log and the cron lock. Apps on Prisma 7 change nothing.
  
  `@temenosjs/better-auth/prisma` is new: `prismaAdapter(db)` stores Better Auth's users and sessions through Prisma 8, for which Better Auth has no adapter yet. What Better Auth writes joins `transaction()`.
  
  `tmn add prisma` now sets an app up with Prisma 8. `tmn db generate`, `tmn db migrate`, `tmn db studio` and `tmn add better-auth` look at `prisma.config.ts` and work on both versions.
- af9560a: The log now says what makes an app slow (ADR-191). On by default, at `warn`: a query over 500 ms, a request that runs the same query 10 times or more (N+1), and an event loop blocked for 200 ms or longer, with the request or job that did it. Values never appear in a logged statement. Change or turn off with `createApp({ logger: { queries, blockedMs } })`. Every database plugin reports its queries; for a client of your own there is `queryStarted()`. New on `/metrics`: `temenos_db_query_duration_seconds`, `temenos_db_slow_queries_total`, `temenos_db_repeated_queries_total`, `temenos_event_loop_delay_seconds` and `temenos_event_loop_blocked_total`, with dashboard panels and two alerts.
  
  `cache.wrap()` computes a missing key once per instance, however many callers ask at that moment, and a `cache.delete()` during that computation is no longer undone by it.
  
  To find a memory leak: `createApp({ ops: { heap: true } })` with `HEAP_TOKEN` serves `/heap` (live objects by type) and `/heap/snapshot` (for Chrome's DevTools). Off by default, and never reachable through `apiProxy()` or `@temenosjs/gateway`.
  
  New guide: a production checklist, with backups, indexes and rolling back a deploy.

### Patch Changes

- f761e0f: Better Auth with Prisma and MongoDB has a guide. Two fixes for MongoDB: a collection call that passes `session: undefined`, as Better Auth's adapter does, now joins the open `transaction()`; and the user dashboard finds a user by a MongoDB id.
- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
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

## 1.3.0

### Minor Changes

- 54e1b05: The audit log works with Prisma, Kysely and MongoDB (ADR-166): `prisma(db, { audit: 'audit_log' })`, and the same option on `kysely()` and `mongodb()`. `audit.record()` takes `actorId` for something the logged-in user did not do.
  
  The user dashboard of `@temenosjs/better-auth` records what administrators do in the audit log, if the app has one (ADR-167): changes to users with the old and new role or ban, sessions ended, downloads, and signing in as a user. Names, emails and other personal data are left out.
  
  Fixed: a value that writes itself as JSON, such as a Prisma `Decimal` or a MongoDB `ObjectId`, shows as its text in log lines and audit entries, not as its inner fields.

### Patch Changes

- Updated dependencies [54e1b05]
- Updated dependencies [b24128c]
  - temenos@1.14.0

## 1.2.0

### Minor Changes

- dd3c652: A job dashboard: see, retry and cancel jobs, crons and failed messages in the browser (ADR-160).
  
  - New plugin `@temenosjs/jobs-dashboard`: `tmn add jobs-dashboard`, then open `/admin/jobs`: an overview, lists with search, columns and bulk actions, a board, crons in words, a page for each job, quick actions with Ctrl K, light and dark, on a phone too. Apps need no frontend build. It is closed until you say who may open it, with `password` or `allow`. Payloads are redacted like the logs.
  - New in `temenos`: `background`, the functions the dashboard is built on (`jobs`, `list`, `get`, `retry`, `remove`, `runCron`, `messages`, `retryMessage`, `discardMessage`), for an admin page or script of your own.
  - **`@temenosjs/bullmq`: a cron run that throws is now retried** (3 tries), as the guide always said and as pg-boss does. Finished cron runs no longer pile up in Redis: the last 20 finished and 1000 failed runs of each cron are kept, those started by hand too.
  - Jobs run from memory: the last 100 that failed for good are kept and counted in `temenos_jobs_failed`.
  - Queue and database plugins can offer `QueueProvider.inspect` and `OutboxStore.deadLetters`; both are optional, and the official plugins that can do so have them.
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

## 1.1.0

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
