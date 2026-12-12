# {{appName}}

Backend built with **Temenos** (Bun + Elysia). Temenos {{temenosVersion}}.
Stack: {{database}} · {{auth}} · {{queue}} · {{mail}} · validation: {{validation}}

## Before writing code
- The installed Temenos is the source of truth, not memory: read `node_modules/temenos/llms.txt`
  and the types in `node_modules/temenos/dist/*.d.ts`.
- See current routes: `tmn routes --json`. Check health of the project: `tmn doctor --json`.
- Skills for common work (open and follow them):
  - New app from a description: `.agents/skills/temenos-new-app/SKILL.md`
  - Add or change a feature: `.agents/skills/temenos-feature/SKILL.md`
  - Write a plugin: `.agents/skills/temenos-plugin/SKILL.md`
  - Upgrade Temenos: `.agents/skills/temenos-upgrade/SKILL.md`
  - Debug a failure: `.agents/skills/temenos-debug/SKILL.md`

## Structure (fixed)
```
src/main.ts · src/app.ts · src/config/env.ts · src/database/ · src/auth/ · src/common/ · src/integrations/
src/modules/<name>/<name>.routes.ts | .service.ts | .schema.ts | .test.ts
```
- Every module has exactly those 4 files. Create modules with `tmn gen module <name>` or
  `tmn gen resource <name>`; never wire `app.ts` by hand when a command exists.
- `*.schema.ts`: Drizzle tables, API schemas, `errors({...})`, `event(...)`.
- `*.service.ts`: plain object with the logic; `job`/`cron`/`on` definitions.
- `*.routes.ts`: `routes()` or `resource()` only; handlers call the service.
- Routes never query the database. Other modules import only `*.service.ts` / `*.schema.ts`.
- App-wide code in `src/common/`; third-party setup in `src/auth`, `src/database`, `src/integrations`.

## Conventions
- Throw module errors (`ModuleError.CODE()`) or the built-in exceptions (`NotFoundException`, …); never return error objects.
- Wrap multi-step writes in `transaction()`; `emit()` events inside it (delivered after commit).
- Events: `event('loan.created', t.Object({...}))` in the module's `*.schema.ts` (data is JSON: dates as ISO strings); `emit(LoanCreated, data)` in the service, inside `transaction()` (stored with the data, delivered after commit, dropped on rollback); `on(LoanCreated, async function notifyMember(data) {...})` added with `.use()`. Delivery is at least once, so listeners must be safe to repeat; name each listener function. For events that survive a crash add `outboxTable()` to the schema and `drizzle(db, { outbox })`. In tests `await t.events.flush()`.
- Jobs: `job('send-reminder', async (p: { loanId: string }) => {...}, { retry })` in the service file, added with `.use()`; start with `await queue.add(sendReminder, { loanId }, { at, delay, key })`, cancel with `queue.cancel(key)`. Payload is JSON. Retried on throw (default 3 tries), at least once, so make handlers safe to repeat. `queue.add` is not inside the DB transaction: to start work after a commit, `emit()` an event and call `queue.add` in its `on()` listener. Durable queue: `app.use(pgBoss({ url }))` from `@temenos/pg-boss`, before the modules. Tests: `t.queue.scheduled(job)` and `await t.queue.run(job)`.
- Cron: `cron('daily-fines', '0 6 * * *', async () => {...}, { timezone: 'Asia/Kolkata' })`, added with `.use()`; runs once across instances (queue schedule with `pgBoss`, else a Postgres advisory lock via the database plugin). Handler must be safe to repeat. Tests: `t.queue.cron`, `await t.queue.run('daily-fines')`.
- Mail: `mailTemplate('due-soon', { props: t.Object({...}), subject: p => ..., render: p => <Email {...p} /> })` (React Email; needs `@react-email/render` + `react`); `await mail.send({ to, template, props })` sends now, `await mail.queue(...)` sends from a background job (5 retries, no duplicates). Plain: `{ to, subject, html | text }`. Provider: `app.use(resend({ from }))` from `@temenos/resend` (key in `RESEND_API_KEY`). With no provider in development the mail is printed to the log. Tests: `t.mail.sent`; queued mail: `await t.queue.run('mail-send')`.
- SMS: `await sms.send({ to, template: 'due-reminder', variables: { title } })` (templates are registered with the provider; `to` is E.164, use `Phone()` on the field; variables are strings); `await sms.queue(...)` sends from a background job (3 tries). Provider: `app.use(msg91({ templates: { 'due-reminder': '<msg91 id>' } }))` from `@temenos/msg91` (key in `MSG91_AUTH_KEY`). No provider in development: printed with the number masked. Tests: `t.sms.sent`; queued: `await t.queue.run('sms-send')`.
- Files: `const { key } = await storage.put(body.file, { folder: 'covers', allow: ['image/*'], maxSize: '5mb' })` (real type read from the bytes: 415 wrong type, 413 too large; random key, private by default; keep `key` in a column); `await storage.signedUrl(key, { expiresIn })` for a link; `storage.get/delete(key)`. Route: `body: t.Object({ file: t.File({ type: [...], maxSize: '5m' }) })` plus `bodyLimit: '6mb'`. No plugin: local disk (`STORAGE_DIR`, links need `STORAGE_SECRET` in production). Buckets: `app.use(s3({ bucket }))` from `@temenos/s3`. Big files: `storage.presignUpload({ folder, contentType })` returns `{ key, url }` for a client PUT, then confirm with `storage.get(key)`. Tests: `t.storage.files`.
- File options: `storage.put(file, { owner: { type: 'member', id }, pii: true, stripMetadata: true })`. With `filesTable()` in the schema and `drizzle(db, { files })` every file gets a row; files stored in `transaction()` are kept on commit, otherwise call `await storage.keep(key)`; unkept files are deleted after 24 h. `pii: true` encrypts the bytes (key ends `.enc`; read with `storage.get`, never `signedUrl`). `createApp({ storage: { scan } })` is the one place for a virus scan (`false`/throw → 422 `FILE_REJECTED`).
- Let the database enforce uniqueness and references: don't pre-check with a query. Violations answer `409 DUPLICATE` / `409 REFERENCE_ERROR` / `400`; for a domain code, name the constraint in `errors({ CODE: [409, '…', { constraint: 'exact_db_name' }] })` and list that object in the module's `errors` option.
- Queue and errors: with no plugin jobs run in memory; `app.use(pgBoss({ url }))` (`@temenos/pg-boss`, Postgres) or `app.use(bullmq())` (`@temenos/bullmq`, Redis) make them durable; a job `key` with BullMQ is its id (a repeat is ignored). `app.use(sentry())` (`@temenos/sentry`, `SENTRY_DSN`, add first) reports 500s and failed jobs.
- Cache: `await cache.wrap('catalog', () => listBooks(), { ttl: 60 })` (JSON values, ttl in seconds); `cache.get/set/delete`; `await cache.increment(key, { ttl })` is an atomic counter. Works with no plugin (per-instance memory); `app.use(redis({ optional: true }))` from `@temenos/redis` shares it across instances and makes rate limits and webhook replay protection hold across instances. A failing cache is a miss, never an error (except `increment`).
- Use `mail`, `sms`, `storage`, `cache`, `queue`, `http` from `temenos` — not vendor SDKs directly.
- Login is required by default; mark public routes `public: true`; use `role` for roles.
- Money is integer paise (`Money`, `rupees()`); times stored in UTC, use `temenos/time`.
- Validate common fields with `Email()`, `Phone({ country })`, `Url()`, `Money()`, `IdParam`, `Pagination`, `DateRange` from `temenos/schemas`; use `refine()` for rules across fields.
- Validation is on by default: unknown fields are stripped, query/params are coerced, text is trimmed (`trim: false` keeps spaces) and bad input gets a `400` `VALIDATION_FAILED` with a `fields` list. Do not hand-write these.
- Responses: declare a `response` schema (use `t.Date()` for dates); extra fields are removed, POST answers 201, an empty DELETE answers 204. Do not filter fields or set those statuses by hand.
- Errors: throw built-in exceptions (`NotFoundException`, `ConflictException`, …) or declare module errors once with `errors({ CODE: [status, 'message'] })` and throw `Err.CODE()`. Never build error response bodies by hand; a plain `Error` becomes a generic 500.
- Routes: one `routes('/prefix', { errors, tag })` per module. Login is required unless `public: true`; use `role: 'admin'` for 403, `timeout: '10s'` and `cache: { maxAge: '1m' }` as route options. Do not write auth checks by hand; get the optional user with `currentUser()`.
- Calling other services: `const api = http.create({ baseUrl, headers })`, then `(await api.post('/charges', { json, idempotencyKey })).json()`. Timeout 10 s, retries on network errors/408/429/502/503/504 (GET, PUT, DELETE; POST only with `idempotencyKey`), the request id is forwarded, a non-2xx throws `HttpError` (`status`, `body`). Wrap a flaky call in `circuitBreaker(fn, { name, failures, resetAfter })`: when open it throws `CircuitOpenError` (a 503). Never use `fetch` directly for service calls.
- The `tmn` command line: every command takes `--json` (one `{ ok, data }` or `{ ok: false, error: { code, message } }` object on stdout, no prompts), `--yes` and `--cwd <dir>`. Settings are in `temenos.config.ts` (`defineProjectConfig` from `temenos/cli`: `app`, `srcDir`, `validation`). Prefer `--json` and flags over prompts.
- Idempotency: a POST that carries an `Idempotency-Key` header runs once per key (user + route + key): a retry gets the first answer with `Idempotent-Replayed: true`, another body is `422`, a running one `409`. Nothing to write; `idempotent: false` opts a POST out, `idempotent: true` adds PUT/PATCH/DELETE. State is in `cache` (use `@temenos/redis` for several instances).
- Operations: `/health` and `/ready` are on, `/metrics` is off: `createApp({ ops: { metrics: { token: env.METRICS_TOKEN } } })` (callers send `Authorization: Bearer`). Any of the three: `false` to disable, `{ path }` to move. A plugin adds a `/ready` check with `health: (ctx) => ...` (return `false` or throw when its dependency is down).
- Logging: use `logger.info('message', { fields })` from `temenos`, never `console.log`. Mark sensitive schema fields `pii: true` or `secret: true` so logs hide them; extra names go in `createApp({ logger: { redact } })`.
- API docs are generated: `/docs` (reference) and `/docs/json` (OpenAPI) from your routes, schemas and `errors`; hide a route with `detail: { hide: true }`. Do not write OpenAPI by hand. Off when `NODE_ENV=production` unless `docs: { enabled: true }`.
- Plugins: add with `app.use(plugin({ options }))`, in the order they depend on each other (a provider before its users). Never reach into a vendor SDK from a module; services depend on contracts (`mail`, `sms`, ...), providers register with `ctx.provide`.
- Auth: declare `AuthUser` once (`declare module 'temenos' { interface AuthUser { role: 'admin' | 'member' } }`) in `src/auth/`; every handler's `user`, `currentUser()`, `role` and `resource()`'s `access` follow it. Routes need a login unless marked `public`.
- An auth provider is a plugin that provides the `Auth` contract: `getSession(request) -> { user, session? } | null`, optional `roles(user)` (only when roles are NOT on the user object), `cookieBased`. Its own routes go in the plugin's `routes` field, never in the contract.
- Better Auth: `app.use(betterAuth(auth))` from `@temenos/better-auth`, where `auth` is the instance built in `src/auth/auth.ts` with Better Auth's own `betterAuth()` (alias one of them on import). It serves `/api/auth/*` and its session becomes `user`; the plugin `prefix` must match Better Auth's `baseURL` path.
- JWT instead: `app.use(jwt({ secret: env.JWT_SECRET }))` or `jwt({ jwks: url, issuer, audience })` from `@temenos/jwt`. `sub` is the id and other claims ride along, so a `role` claim is the role. It mounts nothing — write your own login route and call `sign({ sub, role }, { secret })`.
- Services: import `mail`, `sms`, `storage`, `cache` from `temenos` and call them (`await mail.send({ to, subject, html })`). Never import a vendor SDK in a service; if a call says no provider is installed, add the provider plugin with `app.use(...)`.
- Shutdown is automatic (SIGTERM/SIGINT drain requests, then stop plugins in reverse). Do not add your own signal handlers; put cleanup in a plugin's `onStop`.
- Dates: store UTC; show and group by day/hour with `temenos/time` (`localDay`, `formatLocal`, ...), which uses the `createApp({ timezone })`. Never slice `toISOString()` for a business day.
- Tests against the database: `testApp(app, { database: 'rollback' })` and `await t.ready()` BEFORE any factory, then `await t.stop()` undoes everything. Without `ready()` only requests join the transaction and fixtures commit for real.
- Test data: `defineFactory(db, table, ({ seq, fake }) => ({...}))` from `@temenos/drizzle` (`.create`, `.createMany`, `.build`, `.reload`); seeds are `defineSeed('name', fn)`. Both take the wrapped `db`, never the raw client, so their writes join the open transaction.
- Writing a provider plugin: test it with the shared suites, e.g. `cacheContract('name', async () => startProvider(myPlugin(opts), Cache))` from `temenos/testing/contracts` (also `mailContract`, `smsContract`, `storageContract`, `queueContract`).
- Tests: `testApp(app)` / `testModule(routes, { user })` from `temenos/testing`; `t.as('member-1').loans.post({...})` is a typed client, and `t.mail.sent` / `t.sms.sent` show what would be sent. Never call real services in tests.
- Database: create the client once as `export const db = database(drizzle(...))` and import that `db` everywhere (never the raw client), so it joins the open transaction.
- Connect it in `app.ts` with `app.use(drizzle(db))` (`drizzle` from `@temenos/drizzle`), before the modules. Nest with `transaction()` (a savepoint), not Drizzle's `db.transaction((tx) => ...)`; `await` queries one by one inside a transaction, never `Promise.all`.
- Columns: spread the helpers from `@temenos/drizzle/columns` into tables instead of hand-rolling them — `...timestamps()` (createdAt/updatedAt), `...softDelete()` (deletedAt), `...version()`, `...audited(users)` (createdBy/updatedBy), `money('amount')` (whole paise, with `rupees()`), `encrypted('phone')` (never searchable or sortable in SQL; needs `ENCRYPTION_KEY`).
- Soft delete filters itself only in `resource()` and `paginate()`: in a query you write, add `notDeleted(table)` to the `where`, or deleted rows come back.
- Rows two people may edit at once: add `...version()` and write with `updateVersioned(table, { id, version }, changes)` — the client sends back the `version` it read and a late write gets `409 STALE_VERSION`. Never read-then-update without it.
- `provider(Contract)` reads an installed provider (for plugin and library code). Application code uses `mail`, `sms`, `cache`, `storage` and `transaction()` instead.
- A plain CRUD table: `resource(table, { access, hide, filter, sort, search })` from `@temenos/drizzle` in `*.routes.ts` — it generates the five routes with paging, validation, docs and status codes, picks up `softDelete()`/`version()` automatically, and returns an Elysia instance you can add routes to (the same method+path after it replaces the generated one). Anything it cannot express: write the module with `routes()`.
- `access`: `'public' | 'auth' | role | role[] | { owner: 'column' } | (user, row) => boolean`. `{ owner }` filters the list AND fills that column from the logged-in user, so never make it an input. A function is rejected at startup on `list`/`create`.
- List routes: never hand-write paging. `fromTable(table)` for the row schema (`{ mode: 'insert', omit: [...] }` for a create input), `listQuery(Row, opts)` as the route's `query`, `paginated(Row)` as its `response`, and `paginate(table, query, opts)` as the handler — `fromTable`/`paginate` from `@temenos/drizzle`, `listQuery`/`paginated` from `temenos/schemas`.
- Keep the `filter`/`sort`/`search`/`range` lists in ONE `as const` object passed to both `listQuery` and `paginate`. Nothing is filterable or sortable unless listed, and a field left off is silently ignored, never an error.
- Security: headers are on by default. For a browser frontend pass `createApp({ security: { cors: { origins: env.CORS_ORIGINS, credentials: true } } })` (origins only, no path; `'*'` with credentials refuses to start in production). With a cookie-session auth plugin, cross-origin POST/PUT/PATCH/DELETE are refused `403 CSRF_REJECTED`; give a server-to-server route `{ csrf: false }`. Never add `'*'` to silence a CORS error: add the real origin.
- Rate limits: 300/min per IP on every route by default. Tighten sensitive routes (login, password reset, anything that sends mail/SMS) with `{ rateLimit: { max: 5, per: '15m' } }`; exempt probes with `{ rateLimit: false }`. Behind a load balancer set `security: { trustProxy: true }` (or the number of proxies), otherwise everyone shares one address and `X-Forwarded-For` is deliberately ignored. Never read `X-Forwarded-For` yourself.
- Passwords and secrets: `hash(password)` / `verify(password, stored)` from `temenos/crypto` for passwords (never store or log one, never roll your own); `encrypt`/`decrypt` for data you must read back, or the `encrypted()` column. Keys come only from the environment (`ENCRYPTION_KEY`, old ones in `ENCRYPTION_KEYS_PREVIOUS`); never put a key in code. Never hand-write `node:crypto` ciphers.
- Webhooks: never accept a provider's call without checking it. Use `{ webhook: verifyWebhook('stripe' | 'github' | 'razorpay' | 'standard', env.SECRET) }` on the route (the secret comes from env, never code; give a list while rotating). Do slow work in a job, not in the handler. Never read the raw body or compute an HMAC yourself.
- Limits: bodies over 1 MB are refused `413` and handlers have 30 s. Give an upload route `{ bodyLimit: '20mb', timeout: '2m' }`; never raise `bodyLimit` for the whole app to fit one route. Slow work belongs in a job.

## Commands
tmn dev · tmn test · tmn routes · tmn doctor · tmn db generate · tmn db migrate · tmn build --binary
Every command accepts `--json` and non-interactive flags.

## Always ask the user before
Publishing, deploying, `tmn db migrate` against a non-local database, deleting data or files,
adding paid third-party services, or changing auth/security settings.
