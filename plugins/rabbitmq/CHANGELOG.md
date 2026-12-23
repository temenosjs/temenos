# @temenosjs/rabbitmq

## 1.2.1

### Patch Changes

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

## 1.2.0

### Minor Changes

- a7f70de: `job(name, handler, { onFailure })` runs once when a job's last try fails, with the payload and the error, in the job's tenant (ADR-137). Queue plugins now tell the handler which try it runs (`{ attempt }`); `t.queue.run(job, { attempt })` runs recorded jobs as that try. `tmn openapi --out` (and every `tmn` command that loads the app) no longer cuts off a large answer such as a 1 MB OpenAPI document.

### Patch Changes

- Updated dependencies [a7f70de]
- Updated dependencies [beb88ce]
- Updated dependencies [9af7b64]
  - temenos@1.8.0

## 1.1.0

### Minor Changes

- 022cc01: Database and queue figures, and database timeouts (ADR-132):
  
  - `/metrics` shows how long transactions wait for a connection (`temenos_db_transaction_wait_seconds`, any driver), open transactions, database timeouts, and the pool's busy, idle and waiting connections where the driver counts them (node-postgres, Neon, mysql2; Kysely given `kysely(db, { pool })`).
  - A statement past its statement timeout, or a wait for a connection that timed out, answers `503 DATABASE_TIMEOUT` with `Retry-After: 1` instead of a 500.
  - New apps get `max: 10`, `statement_timeout: 30 s` and `idle_in_transaction_session_timeout: 60 s` in `src/database/db.ts`. In production the Drizzle plugin warns once when the connection has no statement timeout.
  - `/metrics` shows each job queue: `temenos_jobs_waiting`, `_delayed`, `_active`, `_failed` per `queue` (BullMQ, pg-boss, SQS, RabbitMQ, and memory), plus job runs and run time.
  - New alerts (pool exhausted, connection waits, timeouts, jobs piling up, late or failing) and dashboard rows; `temenos/ops/prometheus/temenos-rules.yaml` is the alert rules as a Kubernetes `PrometheusRule`.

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
