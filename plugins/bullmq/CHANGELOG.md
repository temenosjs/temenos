# @temenosjs/bullmq

## 1.5.1

### Patch Changes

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

## 1.5.0

### Minor Changes

- b24128c: The job dashboard shows whether failures are getting worse: how many jobs finished and failed in each half hour of the last day (ADR-164).
  
  - New in `temenos`: `background.history({ job, hours })`, for a page of your own. Queue plugins offer it with the optional `JobInspector.history`; pg-boss, BullMQ and jobs run from memory have it, SQS and RabbitMQ do not.
  - `@temenosjs/bullmq`: workers now keep two small counts a minute for each job name in Redis, for a day.
  - A new overview: the last day as a chart, failures grouped by what went wrong with one button to run a whole group again, and a line for every job with its day, how much went well and what it has in the queue.
  - The board fits a laptop screen and shows more of each error; the buttons of a list stay in sight when the table is wider than the screen; crons and the page of a job show their last day.
  - In both dashboards, messages appear at the bottom right, where they cover no button.

### Patch Changes

- Updated dependencies [54e1b05]
- Updated dependencies [b24128c]
  - temenos@1.14.0

## 1.4.0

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

- 5fd9193: `queue.add` also waits out a short Redis outage when it is called at the moment the connection drops, instead of failing at once with "Stream isn't writeable".
- Updated dependencies [2a0c6eb]
- Updated dependencies [3a557f5]
- Updated dependencies [dd3c652]
- Updated dependencies [c611d13]
- Updated dependencies [5fd9193]
- Updated dependencies [08d73dd]
- Updated dependencies [b8d9ba2]
- Updated dependencies [251ea14]
  - temenos@1.13.0

## 1.3.0

### Minor Changes

- 720b377: `tmn openapi --check` writes nothing and fails (`OPENAPI_OUTDATED`, or `OPENAPI_MISSING`) when the committed `openapi.json` differs from what the app serves, listing the operations added, removed and changed: run it in CI. A job's `onFailure` now also runs when the queue fails the job for good without running it: with `@temenosjs/bullmq`, a job whose worker died twice while running it (BullMQ's stall limit) used to end failed without `onFailure`, whatever tries were left. Queue providers report that case with the new optional `JobRun.gaveUp` (ADR-142). `@temenosjs/bullmq` now needs `temenos` 1.10 or later. The upgrade guide has a "From 1.8 to 1.9" section for the 1.9.0 change where a POST that sets `set.status = 200` answers `200` instead of `201`.

### Patch Changes

- Updated dependencies [5d98965]
- Updated dependencies [a79480b]
- Updated dependencies [720b377]
  - temenos@1.10.0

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

- ec8c75e: `bullmq({ process: false })` adds jobs without running them, so an API can leave its jobs to a separate worker app.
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

## 1.0.1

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
- Updated dependencies [12034f1]
- Updated dependencies [50b3fcb]
  - temenos@1.5.0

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
