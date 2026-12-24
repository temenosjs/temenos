# temenos

## 1.16.0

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
- b450947: A globally installed `tmn` runs the version of `temenos` the app has, as `bunx temenos` does (`tmn new` uses the installed one)

### Patch Changes

- 375edab: Hardening after the attack test (ADR-198).
  
  - **`tmn ai update` asks before it installs a skill from a package outside `@temenosjs/` for the first time** (`--yes` where there is no terminal). Until then the skill is listed in `skipped`.
  - `tmn new system` writes `.env` readable by its owner only.
  - `tmn gen infra --target compose`: services drop every Linux capability and set `no-new-privileges`.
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
- 7f5e056: The README and `llms.txt` start with installing the `tmn` command (`bun add -g temenos`), and guides, messages and generated files that run it through `bunx` say `bunx temenos <command>`
- 1b7fd0b: Faster inserts, queries and cached reads. Drizzle's queries are written in one pass (a request with a query takes 14 to 23% less processor time), Redis commands of requests that arrive together are sent together (with many connections, a cached read answers up to 70% more requests per second), transactions and the request log line cost less, and `@temenosjs/jwt` no longer slows down once it remembers 10,000 tokens.

## 1.15.1

### Patch Changes

- 7d67075: Security fixes from the second round of the review (ADR-196).
  
  - **Sagas: a request id that names a saga step is kept only from another service of the system.** From anyone else, and from a visitor through the gateway, it is replaced (or refused with `401`), so a caller from outside cannot have an event taken as a step's answer. `forwarder()` sends on the request id the app gave the request. Apps that use sagas should update.
  - **`verifyWebhook('paypal')` refuses a delivery whose signed time is older than four days** (PayPal retries for three) and remembers a delivery for as long; `tolerance` changes both.
  - **`search.remove()` passes on only ids a document can have, and `search.query()` checks the shape of filter values** when it runs; the Typesense plugin quotes ids.
  - **`audit.list()` refuses a filter that is not text.**
  - **`tmn client` writes the visitor's address into the `/api` route** of SvelteKit, Astro, Nuxt, SolidStart and TanStack Start (`proxy(request, { address })`; `address` may be a function). A trusted proxy's `X-Forwarded-For` (`TRUST_PROXY` on the site) is used before it.

## 1.15.0

### Minor Changes

- f761e0f: `tmn add better-auth` works in Prisma and MongoDB apps: it writes `src/auth/auth.ts` with the right adapter and, for Prisma, adds Better Auth's models to `prisma/schema.prisma`.
- 6c24363: Connect a site to your API with one command (ADR-181). `tmn client ../web` finds the kit (Next.js, TanStack Start, Astro, SvelteKit, Nuxt, React Router, SolidStart or Vite) and writes a typed client, an `/api` route that keeps login cookies first-party with no CORS to set up, and the types of every route in one file that imports nothing. `tmn dev` keeps that file current, `tmn client --check` checks it in CI, and `tmn client --out <file>` writes it for a site in another repository.
  
  New entry point `temenos/frontend`: `apiClient()`, `apiProxy()`, `unwrap()`, `ApiError` and `isApiError()`.
  
  The CSRF check also accepts a request from the site named by `X-Forwarded-Host`, so a site behind a proxy need not be listed. `SystemApp` keeps the typed routes of a service that also has a wildcard route, such as Better Auth's.
- 6789286: Three more database plugins (ADR-183). `@temenosjs/mikro-orm` (Postgres) makes `orm.em` the entity manager of the current request and of the open `transaction()`. `@temenosjs/sequelize` (Sequelize 6, Postgres) makes models and `db.query()` join `transaction()` by themselves. `@temenosjs/dynamodb` sends the writes of a `transaction()` together at its end, all or none, and keeps events, files, the audit log and cron locks in one table; `testApp({ database: 'rollback' })` cannot work on it and says so. Add one with `tmn add mikro-orm`, `tmn add sequelize` or `tmn add dynamodb`.
- f21791f: Two more database plugins (ADR-182): `@temenosjs/mongoose` and `@temenosjs/typeorm` (Postgres). Models, repositories, `db.manager` and query builders join `transaction()` by themselves, with no session or manager to pass along. Both have the outbox, the files table, the audit log, the cron lock, clear constraint errors and `testApp({ database: 'rollback' })`. Add one with `tmn add mongoose` or `tmn add typeorm`.
- 558bff4: Five more email providers (ADR-169): `@temenosjs/sendgrid` (Twilio SendGrid), `@temenosjs/ses` (Amazon SES), `@temenosjs/postmark`, `@temenosjs/mailgun` and `@temenosjs/brevo`. Add one with `tmn add sendgrid`, or start with `tmn new my-app --mail sendgrid`; the code that sends mail stays the same. A new app made with `--mail smtp` now passes its own test before `.env` is filled in.
- 11c46f8: Five more payment providers (ADR-170): `@temenosjs/paypal`, `@temenosjs/paddle` (payments and subscriptions, with sales tax and VAT handled by Paddle), `@temenosjs/mollie`, `@temenosjs/cashfree` and `@temenosjs/paystack`. Add one with `tmn add paypal`; the code that takes payments stays the same. `verifyWebhook` knows `'paypal'`, `'paddle'`, `'paystack'` and `'cashfree'`, and `payments.checkout()` takes a `customerPhone`, which Cashfree needs and Razorpay fills in.
- 709dd55: Prisma 8 (ADR-192). `@temenosjs/prisma` takes a client of Prisma 8 as well as 7: `prisma(db, { pool })`, with transactions, clear errors, the outbox, the files table, the audit log and the cron lock. Apps on Prisma 7 change nothing.
  
  `@temenosjs/better-auth/prisma` is new: `prismaAdapter(db)` stores Better Auth's users and sessions through Prisma 8, for which Better Auth has no adapter yet. What Better Auth writes joins `transaction()`.
  
  `tmn add prisma` now sets an app up with Prisma 8. `tmn db generate`, `tmn db migrate`, `tmn db studio` and `tmn add better-auth` look at `prisma.config.ts` and work on both versions.
- af9560a: The log now says what makes an app slow (ADR-191). On by default, at `warn`: a query over 500 ms, a request that runs the same query 10 times or more (N+1), and an event loop blocked for 200 ms or longer, with the request or job that did it. Values never appear in a logged statement. Change or turn off with `createApp({ logger: { queries, blockedMs } })`. Every database plugin reports its queries; for a client of your own there is `queryStarted()`. New on `/metrics`: `temenos_db_query_duration_seconds`, `temenos_db_slow_queries_total`, `temenos_db_repeated_queries_total`, `temenos_event_loop_delay_seconds` and `temenos_event_loop_blocked_total`, with dashboard panels and two alerts.
  
  `cache.wrap()` computes a missing key once per instance, however many callers ask at that moment, and a `cache.delete()` during that computation is no longer undone by it.
  
  To find a memory leak: `createApp({ ops: { heap: true } })` with `HEAP_TOKEN` serves `/heap` (live objects by type) and `/heap/snapshot` (for Chrome's DevTools). Off by default, and never reachable through `apiProxy()` or `@temenosjs/gateway`.
  
  New guide: a production checklist, with backups, indexes and rolling back a deploy.
- 4ec68c5: Security hardening from a review of what an app in production is exposed to (ADR-195).
  
  - **`apiProxy()` and `apiClient()` no longer pass on an `X-Forwarded-For` the visitor wrote.** The site tells the API the visitor's address only when it knows it: set `TRUST_PROXY=1` on the site's server (or `trustProxy`) when a CDN, a load balancer or the host's edge is in front of the site, or give the address the kit knows: `proxy(request, { address })`. `X-Real-IP` and `Forwarded` are dropped too.
  - **Rate limits count an IPv6 address by its `/64`,** the block one connection is given, so a client cannot get a new budget from each of its own addresses. `currentRequest().ip` is unchanged.
  - **`verifyWebhook('github' | 'razorpay')` remembers a delivery by its signature,** not by `X-GitHub-Delivery` or `X-Razorpay-Event-Id`, which the signature does not cover. The same signed body is refused for 24 hours whatever id comes with it.
  - **`ops.heap` needs a token of at least 32 characters** (`openssl rand -hex 32`): the route is outside the rate limit and a snapshot holds every secret in memory.
- 75fc54a: Each plugin now names the major versions of its underlying package that it was tested with, and `tmn doctor` warns about one outside them (`plugin-packages`), because Bun installs it without a word (npm refuses): `mongodb` 6 to 8 (8 is new and passes), `prisma` 7 and 8, `kysely` 0.28 and 0.29, `mysql2` 3, `@libsql/client` 0.10 to 0.18, `nodemailer` 7 to 11, `amqplib` 2.2 and later 2.x. `amqplib` before 2.2 was accepted but never worked properly: the plugin could not reconnect, or never connected.
  
  The docs of `@temenosjs/posthog` now say that `refreshSeconds` below 5 has no effect with `POSTHOG_SECRET_KEY` and `posthog-node` 6.12 or later.
  
  `@temenosjs/opentelemetry` also accepts version 0.303 of the OpenTelemetry exporters.

### Patch Changes

- f761e0f: Better Auth with Prisma and MongoDB has a guide. Two fixes for MongoDB: a collection call that passes `session: undefined`, as Better Auth's adapter does, now joins the open `transaction()`; and the user dashboard finds a user by a MongoDB id.
- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- aebe1da: `runWithContext(app, fn)` throws the error of a plugin that cannot start (a missing AWS region, a refused database login) and does not run `fn`. Before, `fn` ran without that plugin and failed later with a misleading message, such as "no Mail provider is installed".
- f8034bb: The framework is called Temenos JS now, in the docs, READMEs, `llms.txt`, the AI kit and the messages of `tmn` (ADR-193). Packages, commands, imports, and the names of alerts, metrics and message headers stay the same, so there is nothing to change in an app.

## 1.14.0

### Minor Changes

- 54e1b05: The audit log works with Prisma, Kysely and MongoDB (ADR-166): `prisma(db, { audit: 'audit_log' })`, and the same option on `kysely()` and `mongodb()`. `audit.record()` takes `actorId` for something the logged-in user did not do.
  
  The user dashboard of `@temenosjs/better-auth` records what administrators do in the audit log, if the app has one (ADR-167): changes to users with the old and new role or ban, sessions ended, downloads, and signing in as a user. Names, emails and other personal data are left out.
  
  Fixed: a value that writes itself as JSON, such as a Prisma `Decimal` or a MongoDB `ObjectId`, shows as its text in log lines and audit entries, not as its inner fields.
- b24128c: The job dashboard shows whether failures are getting worse: how many jobs finished and failed in each half hour of the last day (ADR-164).
  
  - New in `temenos`: `background.history({ job, hours })`, for a page of your own. Queue plugins offer it with the optional `JobInspector.history`; pg-boss, BullMQ and jobs run from memory have it, SQS and RabbitMQ do not.
  - `@temenosjs/bullmq`: workers now keep two small counts a minute for each job name in Redis, for a day.
  - A new overview: the last day as a chart, failures grouped by what went wrong with one button to run a whole group again, and a line for every job with its day, how much went well and what it has in the queue.
  - The board fits a laptop screen and shows more of each error; the buttons of a list stay in sight when the table is wider than the screen; crons and the page of a job show their last day.
  - In both dashboards, messages appear at the bottom right, where they cover no button.

## 1.13.0

### Minor Changes

- 2a0c6eb: Audit log: who changed what, when and from where, saved in the same transaction as the change (ADR-158). Add `auditTable()` to the schema and pass it to `drizzle(db, { audit: auditLog })` (Postgres, MySQL, SQLite). Then `resource(books, { audit: true })` records every create, update and delete; `insertAudited`, `updateAudited` and `deleteAudited` do it for writes in your own services (`updateVersioned(…, { audit: true })` in a table with `version()`); and `audit.record('loan.returned', { target, before, after, meta })` from `temenos` records a business action. The user, API key, tenant, request id and client address are filled in. `encrypted()` columns and every field hidden in the logs are stored as `[REDACTED]`. `audit.list()` reads the history a page at a time within the current tenant, and `audit.deleteBefore()` trims it. Database plugins can offer the same through `DatabaseProvider.audit`, checked by `auditStoreContract`.
- 3a557f5: Feature flags from a dashboard (ADR-161): new plugins `@temenosjs/posthog` and `@temenosjs/launchdarkly` answer `flags.enabled()` and `flags.value()`; the code that declares and reads flags stays the same. `tmn add posthog` or `tmn add launchdarkly`. With no key, flags are still read from `FLAG_<NAME>` variables; when the service is down, the last known value or the declared default is used. For plugin authors: `FlagsProvider.evaluate` also gets the declared default, `envFlags()` is exported, `flagsContract` tests a provider, and the `Flags` contract is no longer experimental.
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
- 5fd9193: Outgoing webhooks (ADR-157): let your customers receive your app's events at their own address.
  
  - New plugin `@temenosjs/webhooks` (`tmn add webhooks`, on Postgres, MySQL and SQLite): `webhooks({ store, events: [LoanCreated] })` sends every `emit` of a listed event to the endpoints of the tenant it happened in. Deliveries are signed as Standard Webhooks, retried ten times over about three days, kept in a log, and never sent to an address inside your network. `webhookRoutes()` lets customers manage endpoints, rotate secrets, read the log and resend.
  - New in `temenos`: `currentEvent()` answers `{ id }` in a listener, the same id when the listener is retried, so it can do its work once.
- 08d73dd: Requests no longer hang while Redis is down, and the outbox cleans up after itself (ADR-155).
  
  - `@temenosjs/bullmq`: `queue.add` waits up to `timeout` (new option, default 2000 ms) for Redis and then throws, instead of holding the request until Redis is back. A job refused this way is not sent later, so trying again adds it once. The plugin opens one more Redis connection per instance.
  - `transaction()` waits a second at most for the jobs added inside it to reach the queue, whatever the queue plugin. They are in the outbox, which hands them over once the queue answers.
  - **Delivered rows are now deleted from the outbox table after 7 days.** Set `createApp({ outbox: { keep: '30d' } })` for another time, or `keep: false` to keep every row as before. Events still waiting and dead letters are never deleted. Needs the new version of the database plugin too; no migration.
- b8d9ba2: Subscriptions on Stripe and Razorpay, and both in one app (ADR-156).
  
  - `definePlans()` declares plans in code, with a price per currency, a period and a trial; the plugin makes them at the provider on first use. `subscriptions.start/get/change/cancel/uncancel/manage` runs them on the provider's hosted pages, where the card is saved. The webhook emits `SubscriptionChanged` (the whole subscription, with `access`), `SubscriptionPaid` and `SubscriptionPaymentFailed`. Add the subscription events to the webhook in the provider's dashboard.
  - An app can install `stripe()` and `razorpay()` together: each `payments.*` and `subscriptions.*` call names one with `provider`, `tmn add` gives the second its own webhook address, and payment events now carry `provider`.
  - `@temenosjs/stripe` no longer emits `PaymentSucceeded` or `PaymentFailed` for a Stripe Checkout that starts a subscription.

### Patch Changes

- 251ea14: A user dashboard for apps with Better Auth, served by the app itself (ADR-162).
  
  `betterAuth(auth, { dashboard: true })` serves a page at `/admin/users` to search, edit, ban, sign out and delete users, change roles, see sessions, sign-in methods and organizations, and show your own data about a user. The list has table, board and list views, filters, columns you can move, resize and hide, CSV export, actions on several users and undo. It is built from your Better Auth config: your additional fields, sign-in methods and plugins appear on their own. `tmn better-auth admin <email> [--create]` makes the first administrator. See the [user dashboard guide](https://temenosjs.github.io/temenos/guides/user-dashboard).
  
  Off unless you switch it on: an app that does not set `dashboard` behaves as before.

## 1.12.0

### Minor Changes

- a7a4d80: Fixes from Pageloom's 1.10.0 report (ADR-154).
  
  - `@temenosjs/better-auth`: Better Auth's rate limits no longer trust the `X-Forwarded-For` a client sends. The plugin hands Better Auth the address Temenos works out (`TRUST_PROXY`), so a made-up header no longer gets a fresh limit on each request, and padded headers no longer put real users in one shared bucket. New `rateLimitStorage()` for Better Auth's `rateLimit.customStorage` keeps its counters in the app's cache, shared by every instance.
  - `queue.add` inside `transaction()`, with an outbox table, is now part of the transaction: the job is stored with the data, queued after the commit, retried until the queue takes it, and dropped on rollback. A queue that is down right after a commit no longer loses the job.
- 2e9c29e: Logging (ADR-153). In a terminal outside production, log lines are now readable (`09:41:02.123 INFO  GET /books/12 200 3.42ms  requestId=...`, error stacks below); elsewhere they stay JSON. Choose with `createApp({ logger: { format } })` or `LOG_FORMAT`. `LOG_LEVEL` sets the level when `createApp` does not. New `logger.levels` sets a level per module, plugin or job (`{ loans: 'debug' }`), and `setLogLevel(app, level, part?)` changes a level while the app runs. Request lines: `requests: { slowMs }` writes slow requests at `warn` with `slow: true`, `requests: { sampleRate }` keeps a share of successful ones (failures are always written), `requests: false` turns them off. Plugins receive every line with `onLog` in `setup`, and `opentelemetry({ logs: true })` sends log lines to the collector as OpenTelemetry logs linked to their traces.
- 52644b4: Rate limits for SaaS apps (ADR-152). `rateLimit` now counts `by: 'apiKey'` or `by: 'tenant'` (or a function returning a name, such as the email a login is for), takes `max` as a function for per-plan budgets, accepts a list of limits that all apply (checked in order; a refused request is not counted by the later ones), and offers `algorithm: 'sliding'` so a client cannot send twice the budget across a window edge. Sliding windows read the previous window with the new optional `Cache.count` (memory, `@temenosjs/redis` and `@temenosjs/memcached` have it; `cache.count(key)` is public). `@temenosjs/better-auth` now limits its sign-in, sign-up, password reset and code routes to 10 a minute per address and 5 per 10 minutes per account (`betterAuth(auth, { rateLimit })` to change, `false` to turn off). `trustProxy` defaults to the `TRUST_PROXY` environment variable; production logs a warning when `X-Forwarded-For` arrives while it is off, `tmn doctor` warns when deployment files do not set it, and `tmn gen infra --target k8s|helm` sets `TRUST_PROXY=1` on the service behind the ingress. Also: app limits with `always: true` count on routes with their own `rateLimit`; requests to unknown paths (404) count against the app budget; `{ concurrent, by }` caps requests in flight (`429 CONCURRENCY_LIMITED`); `cost` makes a request use several units (new optional `Cache.incrementBy`); `rateLimitFallback` decides what happens when the shared cache fails, and now defaults to counting in memory instead of letting requests through; `/metrics` shows `temenos_rate_limited_total{route,limit}` and `temenos_rate_limit_store_errors_total`; `@temenosjs/gateway` accepts a list of limits.
- 203c930: React Email as a plugin (ADR-150). `tmn add react-email` sets an app up for React Email 6 templates (`react-email`, `react`, `react-dom`, JSX in `tsconfig.json`) and adds the development tool `@temenosjs/react-email`: `tmn dev` serves a preview of every `mailTemplate()` in `src/**/*.mail.tsx` (desktop, mobile, plain text and HTML, props from the schema's `examples` and editable, refreshed on save), and `tmn mail` lists templates or prints one rendered. New `renderMail(template, props)` in `temenos` renders a template exactly as `mail.send` does, for previews and tests.
- f65cf5a: The default security headers now cover Helmet's (ADR-151): `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Origin-Agent-Cluster: ?1`, `X-DNS-Prefetch-Control: off`, `X-Permitted-Cross-Domain-Policies: none` and `X-XSS-Protection: 0`. `fetch()` from a `cors` origin is unaffected; files from `/_storage` send `Cross-Origin-Resource-Policy: cross-origin` so a frontend can show them. A route that serves images to another origin sets that header on its own `Response`, or the app overrides it in `security.headers`.
- 248351b: New plugin `@temenosjs/server-timing` (ADR-149): a `Server-Timing` header on every response with how long each phase of the request took and the total, shown in the browser's network panel. Off in production unless `enabled: true`; `allow: ({ request, path, user }) => boolean` limits it per request. `tmn add server-timing` adds it before the modules.

## 1.11.0

### Minor Changes

- b4cc838: `tmn doctor` works when the app connects as a least-privilege database user (ADR-145). `MIGRATION_DATABASE_URL` (or `MIGRATION_DATABASE_URL_FILE`), when set, is the URL `tmn db migrate` and `tmn doctor` use instead of `DATABASE_URL`: the owner of the tables, while the app keeps its own user and never reads it. Without it, on Postgres, doctor no longer skips the migrations check when the user may not read Drizzle's migrations table: it judges which migrations are applied from the tables and columns they create, which the system catalog shows to any user, and says so. `tmn db migrate` as such a user stops with a message that names `MIGRATION_DATABASE_URL`. `tmn upgrade` now points at code a newer release has an API for, or whose behaviour a release changed, with file and line ("Worth a look", `hints` in `--json`), from codemods that change nothing: `current-request`, `env-boolean-number`, `job-on-failure`, `status-wins` and `openapi-file`. A codemod may now have `hints(file, source)` instead of, or as well as, `transform`.
- ea98ea5: `realtime.publish()` stays in the current tenant (ADR-148). Inside a tenant's request, socket handler, job or listener, a message with no `to.tenantId` now reaches only that tenant's streams and sockets, `to: { userId }` included. Before, it reached every tenant's. To send to every tenant on purpose, use `to: { allTenants: true }`; `to: { tenantId }` still names a tenant outright. Apps without tenants are unchanged.

### Patch Changes

- b8982d3: WebSocket messages cost less (ADR-147). A socket route's messages are taken from Bun directly instead of through Elysia's per-message wrapper (a new object with fifteen bound functions and several promises per message), and a handler that waits for nothing no longer makes a promise. Frames are read and answers sent exactly as before; a handler now gets the same `ws` object for every message of a socket. On one core, a socket route that answers each message went from about 3.7-4.1 to 2.2-2.9 µs of server CPU per message (274k-324k to 412k-559k messages a second). Routes with their own `parse` or `response` keep Elysia's path.
- d889f5b: Security fixes from a review of auth, tenants and the gateway (ADR-146):
  
  - An API key's scopes now hold behind a gateway and across `service()` calls. Before, the next service saw the user without the key, so `requireScope()` there let a key with fewer scopes through. The service token now carries the key's prefix, id, tenant, scopes and `data`, and `currentApiKey()` answers in the next service too.
  - `@temenosjs/oauth`: the `redirect` of a login link could leave the site through a tab, newline or backslash (`/%09/evil.example`), since a browser drops those from a URL. Such targets now land on `/`.
  - `@temenosjs/gateway` (`auth: 'verify'`) no longer passes the `x-api-key` header on, and builds the outgoing request from its parts, so no credential header can reach the services.
  - A service answers `404` to calls through a gateway on its health, readiness and metrics routes, whatever their configured path (the gateway only knew the default paths).
  - `@temenosjs/jwt`: a token without a `sub` logs nobody in (it was a user with id `''`); a `secret` shorter than 32 bytes logs a warning.
  - `@temenosjs/api-keys`: a record whose user has no id logs nobody in.
  - Idempotency keys are kept per user and tenant, so the same person in two workspaces never gets the other's stored answer.

## 1.10.0

### Minor Changes

- 720b377: `tmn openapi --check` writes nothing and fails (`OPENAPI_OUTDATED`, or `OPENAPI_MISSING`) when the committed `openapi.json` differs from what the app serves, listing the operations added, removed and changed: run it in CI. A job's `onFailure` now also runs when the queue fails the job for good without running it: with `@temenosjs/bullmq`, a job whose worker died twice while running it (BullMQ's stall limit) used to end failed without `onFailure`, whatever tries were left. Queue providers report that case with the new optional `JobRun.gaveUp` (ADR-142). `@temenosjs/bullmq` now needs `temenos` 1.10 or later. The upgrade guide has a "From 1.8 to 1.9" section for the 1.9.0 change where a POST that sets `set.status = 200` answers `200` instead of `201`.

### Patch Changes

- 5d98965: List routes are faster again (ADR-144). `listQuery()`'s `page` and `limit` defaults are applied by Temenos with one check each instead of Elysia's walk of the whole query (a list route in process: about 70 to 33 µs); the API reference still shows them. On Postgres, `paginate()` and `resource()` lists map the rows of a reused query without Drizzle's per-column lookups. The copy Elysia makes of a response after encoding no longer checks union members one by one where every member is copied as it is (dates, nullable columns). Same output; over Postgres a filtered list went from about 5k to 6.3k-7.3k requests a second on one core, and the app spends 15-25% less CPU per list request.
- a79480b: Faster list routes (ADR-143). `paginate()` and `resource()` lists on Postgres build their query once per shape (filters, search, range, owner, sort) and reuse it with each request's values, and count the total only when the page is full. Responses with dates (`t.Date()`, every `fromTable()` timestamp) are encoded along the paths that hold one instead of TypeBox's full walk, with the same output. Over Postgres, `GET /books` went from about 4k to about 6k requests a second on one core.

## 1.9.1

### Patch Changes

- cfa774a: Faster requests on routes with a number, integer, boolean or date in their params, query, headers or body: Elysia's `t.Numeric()`, `t.Integer()`, `t.BooleanString()`, `t.Date()` and the other string-coercing types carried a `default` only for an error message, which made Elysia apply schema defaults on every request. Temenos drops that filler default (a default the app gives is kept), so `GET /books/:id` serves about 30% more requests a second and a POST with an integer field about 60% more. WebSocket message bodies are checked with a compiled schema. No behaviour changes (ADR-141).

## 1.9.0

### Minor Changes

- 2cd7964: Realtime catch-up now says when it is not whole: after a gap longer than what is kept (5 minutes or 100 messages), an SSE stream sends a `resync` event and a WebSocket is sent `{ resync: true }`, which `connectSocket` hands to the new `onResync` listener, so the app reloads its state. A socket's catch-up covers its channels and the rooms it joins in `open`; a room joined later starts from its next message. The channel name `resync` is reserved. Slow clients cut off for not reading are logged with path, user, tenant and bytes waiting, and counted as `temenos_realtime_slow_clients_total` on `/metrics`, with `temenos_websockets_open` for open sockets (ADR-140).

### Patch Changes

- 76e96ae: Bun 1.5: `tmn new` and `tmn gen infra` write Dockerfiles on `oven/bun:1.5-slim`. Temenos still runs on Bun 1.2 and later, and new apps keep `@types/bun` `^1.4` (it installs 1.5 where allowed, and still installs under a 14-day minimum release age).
- 5f957af: A status the handler chose always wins over the response defaults: a POST that sets `set.status = 200` (or returns `status(200, value)`) now answers `200` instead of `201`, and a DELETE that sets `200` is no longer turned into `204`. Idempotency replays such a POST as `200`. A POST or DELETE that chooses nothing still answers `201` / `204`. **Upgrading:** tests and clients that expect `201` from a POST that sets `200` now see `200`; see [Upgrade Temenos](https://temenosjs.github.io/temenos/guides/upgrading#from-1-8-to-1-9).

## 1.8.0

### Minor Changes

- a7f70de: `job(name, handler, { onFailure })` runs once when a job's last try fails, with the payload and the error, in the job's tenant (ADR-137). Queue plugins now tell the handler which try it runs (`{ attempt }`); `t.queue.run(job, { attempt })` runs recorded jobs as that try. `tmn openapi --out` (and every `tmn` command that loads the app) no longer cuts off a large answer such as a 1 MB OpenAPI document.
- beb88ce: WebSocket apps made simple (ADR-136): rooms (`realtime.join`/`leave`, `publish(..., { to: { room } })`, `skipSender`), who is online (`presence: true`, `realtime.online(room)`), sockets catch up on reconnect (`?lastEventId=`), a value returned from `open` is sent, a dependency-free browser client (`connectSocket` from `temenos/client`), `t.socket()` in tests, and `tmn gen socket <name>`.
- 9af7b64: WebSockets at scale (ADR-138): channel messages reach sockets through Bun's native topics (one subscription per instance and channel instead of one per socket; at saturation p99 delivery went from seconds to about 100 ms); a socket with more than 1 MB waiting for a client that stopped reading is closed instead of growing server memory (500 stalled sockets took an instance to 8.3 GB before); a socket message larger than `bodyLimit` (1 MB by default, was 16 MB) closes the socket with 1009; an SSE client resuming with `Last-Event-ID` no longer gets a message twice when Redis delivers it live after the replay. New `ops/load/k6-ws.js`.

## 1.7.0

### Minor Changes

- 96b9ee4: `runWithContext(app, fn)` and `currentRequest()` are now public. `runWithContext` runs code from a script, a test or your own scheduler as work of the app: its plugins start if they have not, and `db`, `transaction()`, `cache`, `mail`, `emit`, `currentUser()` and `currentTenant()` work inside (options: `user`, `tenantId`, `requestId`). `currentRequest()` answers `{ id, ip }` of the current request (the client address follows `security.trustProxy`), or `null` outside one. `defineEnv` now reads `t.Boolean()` (`true`/`false`/`1`/`0`) and `t.Number()` from the environment's strings instead of refusing them.
- 72b1a9e: Sagas now track their steps by name, so deploying a saga with steps added or removed no longer breaks the runs already in flight. A run waiting on a step whose position moved still takes its reply; an undo only undoes the steps that ran in that run (a run that never charged is never refunded); a run waiting on a step that was taken out is undone with the reason; and each instance warns at start about in-flight runs whose steps are gone. A step's request id now ends in the step's name (`<request>.saga:<id>:reserve-copy`), as the docs said; replies to runs started on 1.6 are still taken. `SagaRecord` gains the optional `stepName` and `ran`. `tmn gen resource` no longer says the routes need a login in an app without auth, and `tmn gen service` now says `bunx tmn dev --all`, like `tmn new system`.

## 1.6.0

### Minor Changes

- a63186d: Several ways to sign in, and richer API keys (ADR-131):
  
  - An app may install more than one Auth provider, such as `betterAuth(auth)` for browsers and `apiKeys(...)` for scripts. A provider that claims a request (an API key) answers alone; the others are asked in the order they were added. Roles come from the provider that found the user, and the CSRF checks follow it. `tmn add` adds a second auth plugin beside the first.
  - `AuthSession.tenant`: a credential that belongs to a tenant makes it the request's tenant, and a request for another tenant (`tenantFromPath`) is `403 TENANT_MISMATCH`.
  - `@temenosjs/api-keys`: `prefix` takes a list (`['sk_live', 'sk_test']`) and `find(hash, { prefix })` is told which matched; a record may carry `id`, `tenant`, `scopes` and `data`, read with `currentApiKey()` or `apiKeyOf(user)`; `requireScope()` is a guard for scopes.
- 15f0553: `tmn gen infra --target helm` writes the Kubernetes deploy as a Helm chart (migrations as a pre-upgrade hook, values that stay yours). The Kubernetes output gains NetworkPolicies (only the system, Prometheus and, for the edge, the ingress reach a service) and a Prometheus operator component with a `ServiceMonitor` and the shipped alerts as a `PrometheusRule`. Fixed: a SQLite service's migration in Kubernetes had no `DATABASE_URL`.
- c380886: `tmn gen infra --target k8s` writes Kubernetes files for a system of services or a single app: a kustomize base per service (Deployment with `/health` and `/ready` probes, Service, autoscaler, disruption budget, hardened non-root pods, a migration Job), an overlay that stays yours, Secrets by reference, and `build.sh`/`deploy.sh` that run migrations before the rollout. Successful calls to `/health`, `/ready` and `/metrics` are now logged at `debug`, so probes do not fill the log.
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

- e0f1120: Rollback tests with the real login (`testApp(app, { database: 'rollback', auth: 'real' })`) now look the session up inside the test transaction, so a sign-up made in the test is accepted instead of answering 401. `tmn doctor` says when it may not read the migrations table instead of calling migrations unapplied, judges shared state from the cache plugin the loaded app really adds (a Redis plugin added only when `REDIS_URL` is set no longer counts when it is not), and names the queue the app uses instead of always mentioning pg-boss.

## 1.5.0

### Minor Changes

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
- 50b3fcb: Fixes from the 1.4.0 retest of a three-service shop.
  
  - Sagas: `.onDone((input, results) => …)` and `.onUndone((input, reason) => …)` run once when a saga finishes or has been undone, in a transaction with its final state, so an order can be marked confirmed or cancelled with its reason.
  - Sagas: a `failOn` refusal keeps its reason. The saga's error is `<step>: <event>: <reason>`, from the event's `reason` or `message` field, its data, or `failOn: { event, reason: (data) => … }`.
  - Sagas: steps run under the id of the request that started the saga, so `tmn dev --all --grep <request id>` follows one order through every service.
  - `tmn new system` publishes Postgres on 5432 or, when that port is taken, the next free one (`--db-port` to choose); `tmn gen service` writes database addresses with the system's port.
  - `tmn new system` lists `bun install` before the first `tmn` command.
  - `tmn dev --all` writes and applies a new service's first migration.
  - `tmn gen resource` in an app without auth writes public routes and a test that does not expect a 401.
  - A message stuck on a database that does not answer logs a warning, and a line when it is back.
  - `withEnv(vars, () => import(...))` in `temenos/testing` imports a service with its own settings, for `testSystem` with a database per service.

## 1.4.0

### Minor Changes

- 0be737b: Production gaps in systems of services:
  
  - The tenant travels with `service()` calls and with events and commands, signed, so the other service works for the same tenant.
  - Overload protection: an instance handles at most `createApp({ service: { concurrency } })` messages at once (default 5); it stops taking messages while its database does not answer instead of dead-lettering them; a call to another service gets no more time than its request has left (`x-timeout-ms`), down the whole chain.
  - Day-one setup: `tmn new system` writes a development `compose.yml` and a ready `.env` (`--broker nats`); `tmn gen service` adds the broker, the outbox/inbox/saga tables, the contracts package, `.env` and `.env.test`; `tmn dev --all` creates local databases and applies migrations first; `tmn` commands inside a service get the system's `.env`.
  - A `message handled` log line per consumed message; `tmn db generate` fails when drizzle-kit could not load the schema; no `CONCURRENTLY` warning for indexes on new tables.
- a7bd180: Realtime across instances and replay: `redis()` from `@temenosjs/redis` now carries `realtime.publish` messages to the streams of every instance (Redis pub/sub, reconnected on its own). A browser that reconnects gets the messages it missed through `Last-Event-ID` (the last 100 per channel, kept 5 minutes), also on another instance. `RealtimeProvider` gains an optional `recent(channel)`.
- a7bd180: WebSockets with the route rules, and live connections through the gateway. A `.ws()` route on a `routes()` module now runs its handlers as the user and tenant who connected (so `currentUser()`, the database and `realtime.publish` work), checks each message against `body` and answers bad messages and thrown errors with an `{ error }` frame, limits messages per socket (`messageLimit`, default 100 per 10 s), forwards realtime `channels`, refuses cross-site upgrades that ride a login cookie, honours `public` and `rateLimit`, and is closed at shutdown. `@temenosjs/gateway` passes event streams on as they arrive and joins WebSockets to the service's own socket route; `socketForwarder()` in `temenos/services` does the same for any app.

### Patch Changes

- a7bd180: `testApp().stop()` now puts back the app's own login and providers, so a later test file that imports the same app sees the real ones whatever order the files run in.

## 1.3.0

### Minor Changes

- eea8b54: `ai.generate()` and `ai.stream()` (ADR-119): call a language model from your services with a timeout, schema-checked JSON answers typed from a TypeBox schema, one `AiError` (`503 AI_UNAVAILABLE`, with a `reason`), token counts on `/metrics` and spans when tracing is on. New plugins `@temenosjs/anthropic` (Claude, refusal fallbacks and system prompt caching on by default) and `@temenosjs/openai` (Responses API, nothing stored), added with `tmn add anthropic|openai`. `fakeAi()` in `temenos/testing` answers in tests; `tmn doctor` flags `ai.*` calls without a provider.
- eea8b54: Your own metrics on `/metrics` (ADR-120): `metrics.counter`, `metrics.gauge` and `metrics.histogram` with typed labels, checked names, a cap of 1,000 label sets per metric, and `histogram.time(fn)`. `resetMetrics()` in `temenos/testing` clears the values between tests.
- 0e0b1aa: Sagas undo work whose reply comes too late. When a step's `waitFor` reply arrives after the saga gave up on it (it timed out, or a later step failed), for example a charge that ran once the payments service came back, the step's `undo` now runs with the reply as its result, so the money is refunded. Before, the late reply was ignored. The saga log shows it as `undone` with the reason. Write each `undo` to do nothing for an `undefined` result and to be safe to run twice (`ctx.key` is the same both times). Only replies tied to the saga through the request id are handled; a reply found with `match` is not.

## 1.2.0

### Minor Changes

- 4afdafb: Commands and contract versions between services (ADR-113). `command(name, schema, { owner, version })` declares a request to one service; `send` it from any service (outbox, after commit) and `handle` it exactly once, in its owner (checked at start and by `tmn doctor --system`). `event(…, { version: 2, alsoAs: { event: V1, map } })` publishes the earlier version too while its consumers move, and listeners of v1 and v2 stay apart. New `tmn contracts check | update | graph`: fails on a breaking change against `packages/contracts/contracts.json`, records compatible ones, and shows who publishes and consumes each contract. `tmn new system` writes the snapshot and a `contracts` script.
- 6b60e77: Read models and replay (ADR-115). `readModel(name, { reset }).from(Event, handler)` keeps a local copy of another service's data from its events. `tmn replay <name> --yes` rebuilds it from the messages the broker keeps (reset, then every message in the order it happened); `--since 2d --keep` applies recent ones over it. Brokers gain an optional `replay`: the memory broker, `@temenosjs/broker-postgres` and `@temenosjs/nats` implement it.
- 6b60e77: Sagas (ADR-114). `defineSaga(name, { input, timeout }).step(name, { run, undo, waitFor, failOn, retries })` runs steps across services in order and undoes the finished ones in reverse when a step fails for good or the saga times out. Results are typed (`ctx.results`, `undo`'s argument); each step runs in a transaction with the saga's progress; a `waitFor` step finds its reply through the step's request id, or `match`. With `sagaTable()` from `@temenosjs/drizzle` (`drizzle(db, { sagas })`, Postgres, MySQL, SQLite) a saga resumes on another instance after a crash. New `tmn sagas list | show | retry`. `memorySagaStore()` in `temenos/testing`, `sagaStoreContract()` in `temenos/testing/contracts`.
- 6b60e77: Security across services (ADR-116). `@temenosjs/jwt`: `jwt({ privateKey })` signs in users with a key pair and serves `/.well-known/jwks.json`, `sign({ privateKey })`, `previousKeys` for rotation; other services verify with `jwt({ jwks })`. Messages carry the acting user signed with `SERVICE_SECRET`, so listeners run as the same user, roles included. Contract fields marked `encrypt: true` travel encrypted with `MESSAGE_ENCRYPTION_KEY`; fields marked `pii`, `secret` or `encrypt` are redacted in logs and `tmn dlq`. New `tmn contracts permissions`: a NATS user per service that may publish only what its code emits or sends. `@temenosjs/nats` now sends the user and password of `nats://user:pass@host` (the client ignored them).
- 6b60e77: Testing a system and the gateway (ADR-117). `temenos/testing`: `testSystem({ catalog, loans, … })` runs several services in one process (their `service()` clients reach each other by name, through real timeouts, retries, breakers and signed tokens; one memory broker; retries wait milliseconds) with `system.faults` (`down`, `slow`, `failing`, `brokerDown`, `duplicate`, `outOfOrder`, `heal`); `fakeService<App>(name)`, a typed fake of another service; `runSaga(t, Saga, input, { faults })`; `memoryBroker()` gains `redeliver`, `hold` and `release`. `temenos/services`: `forwarder(name)` passes outside requests on to a service, and `SystemApp`/`SystemClient` type one client over a whole system. New plugin `@temenosjs/gateway`: one public entry point that routes by prefix, checks the user once and passes it on (internal routes stay closed), rate-limits and merges every service's API reference. Fixed: login, CSRF, rate limit, body limit, idempotency and validation options were not found for routes made with `.all()`.
- 6b60e77: Deploying and splitting a system (ADR-118). `tmn build --all` builds every service of a workspace. `tmn gen infra --target compose` writes `infra/compose.yml` (each service with a migration job that runs before it, `/ready` health checks, a database per service, the broker and Redis when used, only the gateway published), one `infra/service.Dockerfile` built from the workspace root, and `infra/.env.example`; secrets stay references, and files you changed by hand are kept. `tmn extract <module>` moves a module of an app into a new service after checking nothing else uses its tables or inner files (`--check` only reports), and writes `EXTRACTED.md`, the plan for moving the data by hand. The AI kit gains the `temenos-microservices` skill.
- 467fd22: Ordering keys and lag metrics for events between services (ADR-112). `event(name, schema, { version: 1, ordered: true })` keeps the messages of one key (the first `id`/`…Id` field, or `ordered: 'memberId'`) in order: each service handles them one at a time, a retry holds back only its key, and a message that could not be published holds back the later ones of its key. `/metrics` adds `temenos_outbox_pending` and `temenos_outbox_lag_seconds` (drizzle outbox tables), and `temenos_consumer_pending` and `temenos_consumer_lag_seconds` per topic. The Postgres broker adds a `key` column on start; NATS publishes keyed messages to `events.<topic>.k<nn>` and gains the `orderedPartitions` option (default 8).

## 1.1.0

### Minor Changes

- 509cbb4: Better Auth's routes in the API reference. A plugin can add to the app's OpenAPI document with the new `definePlugin({ openapi })` hook (ADR-107); what the app documents wins. `@temenosjs/better-auth` uses it: turn on Better Auth's `openAPI()` plugin and `/docs` lists its sign-up, sign-in, session and plugin routes under the `Auth` tag, with their request bodies and responses, instead of one `GET /api/auth/*`. `tmn new --auth better-auth` turns it on.
- 4ba9169: Microservices CLI (ADR-106). `tmn new system <folder>` creates a workspace for several services. `tmn gen service <name>` adds a service app in `services/<name>` (the questions of `tmn new`, its package exporting its source, `createApp({ service: { name } })`, its port in `temenos.workspace.ts`). `tmn dev --all` (or `tmn dev <service...>`) runs every service with hot reload in one prefixed log, with `--grep` to follow one request id. `tmn doctor --system` checks that no service imports another's tables, that every `service()` call names a known service, and lists the internal routes.
- 87f1253: Microservices, first part (ADR-105). `temenos/workspace` adds `defineWorkspace()` for `temenos.workspace.ts`. `temenos/services` adds `service<App>(name)`, a typed client of another service of the system (timeout 3 s, retries, circuit breaker, bulkhead of 100, request id, trace and acting user forwarded; no answer is a typed `503`/`504` error, and `throw error` answers `503`/`502`), and `callerService()`. `createApp({ service: { name } })` (or `SERVICE_NAME`) names the app; calls carry an HS256 service token signed with `SERVICE_SECRET` (`SERVICE_SECRET_PREVIOUS` while rotating), and the token's user becomes the callee's `user`. `routes(prefix, { internal: true })` takes only calls with a valid service token and is hidden from the API reference. Apps that import `temenos/services` need `@elysiajs/eden`.
- 43d6ea9: Events between services (ADR-108). `event(name, schema, { version: 1 })` declares an event other services subscribe to: in an app with a broker plugin, `emit` publishes it through the outbox (after commit, retried until the broker has it) and `on` subscribes the service to it, with retries (5 deliveries, exponential backoff), a dead-letter queue and de-duplication through an inbox table. Without a broker it stays in-process as before. New `Broker` contract (experimental until the first microservices release), optional `inbox` store on the `Database` contract, and in `temenos/testing` a `memoryBroker()` and a `brokerContract` suite for broker plugins.
- fc8fb4a: `tmn dlq list|show|retry|discard` works with the dead-letter queue of the app's broker plugin (ADR-111): see why a service gave up on a message, deliver it again once fixed, or discard it (`--yes`). `/metrics` adds `temenos_messages_published_total`, `temenos_messages_handled_total` (by outcome) and `temenos_dead_letters`. The CLI no longer lets an app it loads (`tmn doctor`, `tmn dlq`, plugin commands) subscribe to the broker.

### Patch Changes

- 088e1bb: New plugin `@temenosjs/broker-postgres` (ADR-109): the `Broker` contract on Postgres tables, so events between services need no new infrastructure. Every service points at one broker database; the plugin creates its schema on start, wakes subscribers with `pg_notify`, takes over deliveries of crashed instances after a lease, keeps messages 7 days and dead letters until retried or discarded. `tmn add broker-postgres` adds it.
- f1d69b4: `tmn routes` now lists an error status that has more than one code (two `409` entries in one `errors()`), as `409 NO_COPY_LEFT|LIMIT_REACHED`. It was left out before.
  
  A `cron()` now runs in every `testApp()` of the same app. Before, a second `testApp(app)` in the same test run had no handler for it, and `t.queue.run('<cron name>')` threw `No handler is registered`.
- 088e1bb: New plugin `@temenosjs/nats` (ADR-110): the `Broker` contract on NATS JetStream (server 2.12+), the default for production. One stream for events with the message id as `Nats-Msg-Id`, one durable pull consumer per service and event, redeliveries through `nak(delay)`, dead letters in their own stream and retried for one service only. `tmn add nats` adds it.
- 2a0f935: An environment value outside a number range (for example `t.Numeric({ minimum: 0 })` given `-2`) is now reported in one line, `FINE_PER_DAY is invalid: Expected number to be greater or equal to 0 (got '-2')`, at startup and in `tmn env set`, instead of a raw validation JSON report.
- 90fc998: Rollback tests: each request sent with `t.client` or `t.request()` runs in a savepoint of the test transaction, so a request whose SQL statement fails (a unique column, a foreign key) undoes only its own writes instead of breaking every request after it in the same test.

## 1.0.0

### Major Changes

- Temenos 1.0. The public API is frozen (ADR-096): nothing breaks from 0.3.2, and a breaking change from here on needs a new major version. Moving from 0.3: `bun add temenos@latest` and each `@temenosjs/*` package you use (see Upgrading).

## 1.0.0-rc.0

### Major Changes

- Release candidate for 1.0. The public API is frozen (ADR-096): no breaking changes from 0.3.2, and from 1.0 on a breaking change needs a new major version. Try it with `bun add temenos@next`.
- `tmn new`, `tmn add` and `tmn new plugin` write the major version of `tmn` itself (`^1`, or `^1.0.0-0` from a prerelease) instead of `^0`, and every official plugin declares `temenos: '^1'`. Moving from 0.3: `bun add temenos@next` and each `@temenosjs/*` package `@next` (see Upgrading).

## 0.3.2

### Patch Changes

- 956001a: `tmn <command> --help` now prints worked examples after the flags, and `tmn --help` points to them.
- e5081df: `tmn` looks better at a terminal: colour, grouped `tmn --help`, aligned flags, arrow-key questions, a spinner for `bun install`, marks and a count for `tmn doctor`, coloured `tmn routes` and diffs, and "Did you mean" for a mistyped command. Pipes, CI, `NO_COLOR` and `--json` get the same plain output as before.
- 98c24c3: npm now links to the docs site: `homepage` points at https://temenosjs.github.io/temenos/ (each plugin at its own page there), and every README links to the matching guide.

## 0.3.1

### Patch Changes

- 83836a7: `ErrorBody` (the body of a documented error) is exported, so a `.d.ts` can be written for exported routes that use `errors`. Before, a plugin or service built with `declaration: true` failed with TS2883 (ADR-097). `SpanOptions` has an optional `headers`: a `Tracing` provider's `span()` then continues the trace in a message's headers instead of the current one, in its own context, so one message's trace never leaks into the next (ADR-101). `@temenosjs/opentelemetry` supports it.
- 3d1a933: The README on npm is the full one, and its links point to the docs site instead of paths that only work in the repository.

## 0.3.0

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

- ec8055d: A cron scheduled more often than every 5 seconds runs on schedule when a database plugin gives it a lock. The lock was kept 5 seconds after each occurrence (to cover clock skew between instances), so a cron set to every second ran about every 6 seconds. The hold now ends shortly before the next occurrence when that comes sooner; each occurrence still runs on one instance, as long as the instances' clocks agree to within the hold.
- 0aec38b: Faster request path. Log lines go to standard output once per turn of the event loop instead of one write per line (outside `NODE_ENV=test`): with `info` logs into a pipe, an empty GET serves 50 to 65 % more requests per second. Lines stay whole and in order, an `error` line is written at once, and what is buffered at exit (a crash included) is written before the process ends; the old one-write-per-line logger could drop up to half of its last lines at `process.exit` when the log pipe was full. The request-logging hook no longer makes every request's outer handler async, and a plugin that has started no longer builds a promise on every request.

## 0.2.0

### Minor Changes

- Apps made by `tmn new` run through `tmn`: the `dev`, `build` and `start` scripts are `tmn dev`, `tmn build` and `tmn start`, so development runs with `NODE_ENV=development` and the project's tools, and `start` runs the bundle in production mode. With `--auth better-auth` the `user` table has a `role` column (default `member`) declared in Better Auth's `user.additionalFields` with `input: false`, so `role` routes work without extra wiring.
- A plugin whose `setup` or `onStart` throws when the server starts listening now stops the app: the error is logged with the plugin's name, the plugins that started are stopped, and the process exits with code 1. Before, `listen()` did not wait for plugins, so the failure was an unhandled rejection and the server kept answering 500 to every request, `/health` included.
- d134faa: `tmn new` writes a `Dockerfile` and a `.dockerignore`: a multi-stage build on `oven/bun:1.4-slim` that bundles the app with `tmn build`, installs only production dependencies, runs as the `bun` user with `NODE_ENV=production`, checks `/health` in a `HEALTHCHECK`, and lets `docker stop` reach the app's graceful shutdown. With SQLite it keeps the database file on a volume. `tmn db migrate` runs inside the image.
- f62823e: Development tools (ADR-093, ADR-094). `temenos/cli` exports `describeEnv(cwd, { values })`, which lists every environment variable of the app and its plugins with owner, type, default, source and whether a start would accept it (secret values never leave the inspecting process; an invalid environment is reported instead of exiting), and `defineTool` for packages named in the new `tools` setting of `temenos.config.ts`: their commands are top-level (`tmn env`), and `tmn dev` runs their `dev` hook with `restart()`. `tmn add devtools` adds `@temenosjs/devtools`. `tmn dev` and the commands that load the app no longer pass the dotenv values `tmn` itself loaded to the app as shell variables, so a changed `.env.local` is read again when the app restarts.

- Safer generators and checks, from the AI kit evaluation. `tmn gen resource` writes `access` with every write (`create`, `update`, `delete`) for `admin` and list and view for any login; before, any logged-in user could create and update. `tmn gen module` exports the module's schema from `src/database/schema.ts` in a Drizzle app, so a table added to it later is no longer silently left out of `tmn db generate`. `tmn doctor` has a `module-loops` warning for two modules that depend on each other without a file-level import cycle, and `tmn graph` no longer counts test files as a module's dependencies.
- The OpenAPI document at `/docs/json` (and `tmn openapi`) lists a prefix's root route as `/books`, the path clients call and `tmn routes` shows, instead of `/books/`.

### Patch Changes

- `tmn` finds a tool named in `tools` of `temenos.config.ts` when it is an installed ESM-only package. It used `require.resolve`, which ignores an `exports` map with only an `import` condition, so `@temenosjs/devtools` as installed from npm was reported as not installed and `tmn env` was an unknown command.
- `tmn doctor`'s `plugin-versions` check compares each plugin's `temenos` peer range with the installed `temenos`, instead of requiring the same minor version. Plugins are versioned on their own (this release is `temenos` 0.2.0 with plugins at 0.1.1), so every app would have been warned.
- A route with a `params` schema (including every `resource()` view, update and delete) answered `500` when the app was served by `listen()` on Bun 1.4: Bun's router gives path params that Elysia's schema defaults cannot redefine (elysiajs/elysia#2045). The params are now copied into a plain object before validation. Tests that call `app.handle()` never went through Bun's router, so they did not see it.
- The published build now reads `NODE_ENV` when the app runs. `bun build` had replaced `process.env.NODE_ENV` with `"development"`, so in 0.1.0 every production behaviour was off in the package: error responses carried stacks, `/docs` stayed on, the CORS `'*'` with credentials check, the HSTS header and the refusal of fake mail, SMS and storage never applied. `tmn build` keeps it a run-time lookup in the app's bundle too, and `tmn build --binary` runs as production unless the host sets `NODE_ENV`.
- 062b536: Faster request path, with no change in behaviour: requests without an `Idempotency-Key` and apps without an auth provider no longer build a promise per request; request logs redact and scrub less work per line; security headers are copied in one step; the logger and plugin registry are kept on the request context instead of a `WeakMap` entry per request. About 14% more requests per second on a GET and 18% on a validated POST over a socket. The Redis and memcached caches now clear each command's timeout timer as soon as the command answers.

## 0.1.0

### Minor Changes

- 781b511: First release of Temenos and its official plugins. Before 1.0 a minor release may change behaviour
  or the API; a patch release only fixes.
