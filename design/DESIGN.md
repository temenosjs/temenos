# Temenos — Design Specification

> Source of truth for the framework. Copy to `design/DESIGN.md` in the repo at setup.
> Changes to anything public go through an ADR in `design/DECISIONS.md` and need the owner's approval.
> Items marked **[VERIFY]** are assumptions about third-party libraries that must be confirmed
> against current documentation or a spike before building on them.

---

## 1. Identity

**Temenos — a fixed structure and a fraction of the code, on Elysia.**

An opinionated backend framework for **Bun + Elysia**. It gives apps a fixed
structure and production defaults (errors, validation, auth, docs, security, jobs, ops) while
the code stays plain TypeScript and Elysia stays visible underneath.

- Name: **Temenos JS** (ADR-193; "Temenos" in this file and in `design/` is the same thing. Greek: the walled precinct around a temple — the structure built around Elysia).
- npm: `temenos` (core + CLI), `@temenosjs/*` (official plugins), `temenos-plugin-*` (community).
- CLI binaries: `temenos` and `tmn`.
- Runtime: **Bun only** (`engines.bun >= 1.2`). Node support is out of scope until requested.
- License: **MIT**.

## 2. Principles

1. **Less code through defaults, not magic.** Safe behavior is automatic; anything automatic is
   visible (`tmn routes`) and replaceable.
2. **Plain TypeScript.** Services are plain objects; dependencies are `import`s.
   No DI container, no injection lists, no decorators, no classes required.
3. **Elysia stays visible.** Every module is a normal Elysia instance. Eden types and Elysia
   plugins work unchanged. Temenos never wraps `.get()`/`.post()`.
4. **One schema, many uses.** One definition (usually derived from the Drizzle table) gives
   runtime validation, TypeScript types, OpenAPI docs and Eden types.
5. **Consistency is the product.** Every endpoint in every app has the same error format,
   auth behavior, validation and docs.
6. **One way to add anything:** `.use()`. Integrations, official plugins, community plugins and
   the app's own modules are all added the same way.
7. **AI-ready.** Any AI agent can create and grow a Temenos app correctly, using files that ship
   with the package (`AGENTS.md`, skills, `llms.txt`) and the `tmn mcp` server (§22).
8. **Small Elysia surface.** Only `packages/temenos/src/elysia/` touches Elysia hooks, macros
   and type internals. An Elysia upgrade should only touch that folder.

## 3. Public API (everything a user learns)

| Group | Exports (from `temenos` unless noted) |
|---|---|
| App | `createApp`, `env` (`defineEnv`) |
| HTTP | `routes`, `t` (Elysia's `t` + extras); `verifyWebhook` (the `webhook` route option); `resource` (from `@temenosjs/drizzle`) |
| Errors | `errors`, `HttpException`, all built-in exceptions, `HttpStatus` |
| Events | `event`, `emit`, `on`, `currentEvent` (`{ id }` in a listener, the same on a retry, or `null`) and the type `CurrentEvent` (ADR-157); `outboxTable` (from `@temenosjs/drizzle`) |
| Jobs | `job`, `queue` (`add`, `cancel`), `cron`; `background` (`jobs`, `list`, `history`, `get`, `retry`, `remove`, `runCron`, `messages`, `retryMessage`, `discardMessage`) for operators, with its types (ADR-160, ADR-164) |
| Mail | `mail` (`send`, `queue`), `mailTemplate`, `renderMail` (ADR-150) |
| SMS | `sms` (`send`, `queue`) |
| Notifications | `defineNotification`, `notifications` (the plugin and its routes), `notify` (in-app, email, SMS, push; each person's settings); the types `NotificationUser` (apps add fields), `NotificationDefinition`, `NotificationOptions`, `NotificationChannels`, `NotificationsOptions`, `NotifyOptions`, `EmailContent`, `PushContent`; `notificationTables` (from `@temenosjs/drizzle`) (ADR-159) |
| Files | `storage` (`put`, `keep`, `get`, `delete`, `signedUrl`, `presignUpload`); `filesTable` (from `@temenosjs/drizzle`) |
| Data | `database`, `transaction`, `queryStarted` (for database plugins and clients of your own, ADR-191); `listQuery` (from `temenos/schemas`); `fromTable`, `paginate`, `resource` (from `@temenosjs/drizzle`) |
| Audit log | `audit` (`record`, `list`, `deleteBefore`); `auditTable`, `insertAudited`, `updateAudited`, `deleteAudited`, `resource({ audit })` (from `@temenosjs/drizzle`) (ADR-158); `audit` option of the other database plugins (ADR-166) |
| Background | `event`, `emit`, `on`, `job`, `cron`, `queue` |
| Search | `defineIndex`, `search` (`query`, `upsert`, `remove`), `indexOn`, `removeOn` |
| Sites | `temenos/frontend`: `apiClient`, `apiProxy`, `unwrap`, `ApiError`, `isApiError`, types `ApiData`, `ApiClient`, `ApiTypes`; `clients` in `temenos.config.ts` (ADR-181) |
| Realtime | `defineChannel`, `realtime` (`publish`, `stream`, `join`, `leave`, `online`): Server-Sent Events to browsers; WebSocket routes are `.ws()` on a `routes()` module with the route rules, `channels`, `presence` and `messageLimit` options and the type `MessageLimitOptions` (ADR-126); rooms, presence, `skipSender`, socket catch-up, `memoryPresence` for providers, `temenos/client` (`connectSocket`) for browsers and `t.socket()` in tests (ADR-136); the `resync` event and frame after a gap too long to replay, `onResync` on the client, and the channel name `resync` reserved (ADR-140); a publish stays in the current tenant unless `to.tenantId` or `to.allTenants` (ADR-148) |
| Flags | `defineFlag`, `flags` (`enabled`, `value`), `envFlags` (the default provider, for plugins); `memoryFlags` from `temenos/testing` |
| Payments | `payments` (`checkout`, `get`, `refund`), the events `PaymentSucceeded`, `PaymentFailed`, `PaymentRefunded`; `definePlans`, `subscriptions` (`start`, `get`, `change`, `cancel`, `uncancel`, `manage`), the events `SubscriptionChanged`, `SubscriptionPaid`, `SubscriptionPaymentFailed`, and the `provider` option for an app with several (ADR-156) |
| AI | `ai` (`generate`, `stream`), `AiError`; `fakeAi` from `temenos/testing` (ADR-119) |
| Metrics | `metrics` (`counter`, `gauge`, `histogram`) on `/metrics`; `resetMetrics` from `temenos/testing` (ADR-120) |
| Services | `mail`, `sms`, `storage`, `cache` (`memoryCache` for development and as a fallback, ADR-053), `search`, `logger` (`setLogLevel`, types `LogRecord`, `LogSink`, `LogLevel`, `LogFormat`, ADR-153), `http` (`http.create`, `circuitBreaker`, `HttpError`, `CircuitOpenError`, ADR-059) |
| Request context | `currentUser` (the logged-in user or `null`, for public routes and background code), `currentRequest` (`{ id, ip }` of the request, or `null`) and the type `CurrentRequest`, `runWithContext(app, [options], fn)` (work of the app outside a request: scripts, tests) and the type `RunWithContextOptions` (ADR-134) |
| Tenancy | `createApp({ tenant })` with `tenantFromHeader`, `tenantFromSubdomain`, `tenantFromUser`, `tenantFromPath`; `currentTenant`, `withTenant`, `requireTenant`, `requireMembership` and the type `MembershipCheck` (ADR-078, ADR-128) |
| Plugins | `definePlugin`, `provider` (read a contract's implementation), contract objects (`Mail`, `Sms`, `Push`, `Storage`, `Cache`, `Queue`, `Auth`, `Database`, `ErrorTracker`, `Tracing`, `Search`, `Payments`, `Ai`, `Flags`, `Realtime`; `Realtime` is experimental until a provider package ships, API-REVIEW §8; `Flags` is stable since its providers shipped, ADR-161; and the `Ai` provider contract until more providers ship, ADR-119); the types a plugin's own declarations must name: `Duration`, `Size`, `CacheOptions`, `ErrorBody`, `ErrorResponses`, `ErrorsInput` |
| Schemas | `temenos/schemas`: `Phone`, `Email`, `Url`, `IdParam`, `Pagination`, `DateRange`, `Money`, `rupees`, `formatMoney`, `paginated`, `listQuery`, `refine`, `transform` |
| Crypto | `temenos/crypto`: `hash`, `verify`, `encrypt`, `decrypt`, `reencrypt` (keys: `ENCRYPTION_KEY`, `ENCRYPTION_KEYS_PREVIOUS`) |
| Time | `temenos/time`: `localDay`, `localHour`, `formatLocal`, `addMinutes`, `hoursUntil`, `hoursBefore`, `isOnTheHour` |
| Testing | `temenos/testing`: `testApp` (options `database: 'rollback'`, `auth: 'real'`; `serve()`, ADR-128), `testModule`, `memoryFlags`, `memoryNotificationStore`, `fakeAi`, `resetMetrics`; `temenos/testing/contracts`: the provider suites and `startProvider`; `defineFactory`, `defineSeed` (from `@temenosjs/drizzle`) |
| CLI config | `temenos/cli`: `defineProjectConfig`, `defineCommand`; for development tools `defineTool` and `describeEnv` (ADR-093, ADR-094) |

Anything not in this table is internal. Adding a public export requires an ADR. The exact surface,
types included, is in `api/*.api.md`, generated from the build; CI fails when it changes without
those reports being updated (ADR-095). The 1.0 review of every export is `design/API-REVIEW.md`.

## 4. App structure (generated by `tmn new`)

```
src/
├── main.ts                 starts the app
├── app.ts                  createApp().use(...)
├── config/env.ts           env schema, validated at startup
├── database/
│   ├── db.ts               Drizzle client wrapped with database()
│   ├── schema.ts           re-exports every module's tables
│   ├── migrations/
│   └── seed.ts
├── auth/auth.ts            Better Auth instance (if chosen)
├── common/
│   ├── guards/             custom route guards
│   ├── errors/             app-wide errors
│   ├── interceptors/
│   ├── schemas/            shared schemas
│   └── utils/
├── integrations/           custom plugins + SDK wrappers
└── modules/
    └── <name>/
        ├── <name>.routes.ts
        ├── <name>.service.ts
        ├── <name>.schema.ts
        └── <name>.test.ts
test/
├── e2e/
└── factories.ts
temenos.config.ts           CLI settings
AGENTS.md                   instructions for any AI agent (§22)
CLAUDE.md                   one line: @AGENTS.md
.agents/skills/             Temenos skills for AI agents (also linked from .claude/skills/)
```

### Module rules (enforced by `tmn doctor`)

1. **Every module has exactly these four files**, even small ones. No single-file modules.
2. `*.schema.ts` holds: Drizzle table(s), API schemas, `errors({...})`, `event(...)` definitions.
3. `*.service.ts` holds: the service object, `job`/`cron` definitions, `on(...)` listeners.
4. `*.routes.ts` holds: `routes()` or `resource()` only. Handlers call the service.
5. **Routes never query the database directly.** (`resource()` is the exception: it calls the
   generated CRUD service internally.)
6. **Other modules import only `*.service.ts` and `*.schema.ts`**, never `*.routes.ts`.
7. App-wide code goes in `common/`, never inside a module.
8. Third-party setup lives in `auth/`, `database/`, `integrations/`, written the way that
   library's own docs describe.

## 5. App bootstrap

```ts
// src/app.ts
export const app = createApp({ timezone: 'Asia/Kolkata', docs: { title: 'My API' } })
  .use(drizzle(db))
  .use(betterAuth(auth))
  .use(pgBoss())
  .use(resend())
  .use(redis({ optional: true }))
  .use(memberRoutes)
  .use(loanRoutes)

export type App = typeof app          // imported by the frontend for Eden
```

`createApp()` returns an Elysia instance pre-loaded with: request context, error handler,
validation defaults, security defaults, logger, health/ready/metrics routes, OpenAPI (when
enabled), graceful shutdown and the macro set (§7).

`createApp` options: `timezone`, `docs` (`{ title, version, path='/docs', enabled }`),
`security` (`cors: { origins, credentials? }`, `csrf: false | { origins? }`,
`headers: false | { [name]: string | false }`, `rateLimit: false | RateLimitOptions | RateLimitOptions[]` (`{ max, per, by?, algorithm? }`; default 300 per minute per IP), `trustProxy: boolean | number` (default from `TRUST_PROXY`), `rateLimitFallback: 'memory' | 'allow' | 'refuse'`,),
`logger` (`level`, `redact`), `bodyLimit` (bytes or `'1mb'`; default 1 MB; the route option `bodyLimit`
overrides it), `ops` (`health`, `ready`: `false | { path?, token? }`, on; `metrics`: `boolean | { path?, token? }`, off;
token from `METRICS_TOKEN` for metrics).

## 6. Environment

```ts
// src/config/env.ts
export const env = defineEnv({
  DATABASE_URL: t.String(),
  PORT: t.Numeric({ default: 3000 }),
  CORS_ORIGINS: t.CommaList(t.String({ format: 'uri' })),
  BETTER_AUTH_SECRET: t.String({ minLength: 32, secret: true }),
})
```

- Validated at startup; failure prints every missing/invalid variable and exits non-zero.
- Plugins declare their own env (`RESEND_API_KEY`, …) and it is validated the same way.
- `secret: true` values are never logged and are masked in `tmn doctor`.
- In production, `CORS_ORIGINS` containing `*` together with credentials refuses to start.

## 7. Routes

### `routes(prefix, options?)`

Returns a prefixed Elysia instance with Temenos macros enabled.

```ts
export const loanRoutes = routes('/loans', { errors: LoanError, tag: 'Loans' })
  .get('/overdue', ({ query }) => loanService.overdue(query), { query: OverdueQuery, response: t.Array(Loan) })
  .post('/', ({ user, body }) => loanService.borrow(user, body), {
    role: 'member',
    body: LoanInput,
    response: Loan,
  })
```

Module options: `errors` (one `errors()` object or a list — documented on every route of the
module), `tag` (OpenAPI tag, default derived from prefix), `public` (whole module public),
`guard` (checks before validation on every route of the module, ADR-128).
Jobs, listeners and cron are registered with `.use()` in the module's service file or in
`app.ts` (ADR-009).

### Route options (Elysia macros) — verified in Phase 0 (ADR-002, ADR-004)

| Option | Meaning | Default |
|---|---|---|
| `public: true` | No login required | Login required on every route |
| `role: 'admin' \| [...]` | Role check → 403 | none |
| `guard: check \| [...]` | Runs before validation, after login and `role`; throw to refuse. Types `RouteGuard`, `GuardContext` (ADR-128) | none |
| `errors: [...]` | Extra documented errors for this route | module `errors` |
| `rateLimit: { max, per, by?, algorithm? } \| [...] \| false` | 429 when exceeded; `by: 'ip' \| 'user' \| 'apiKey' \| 'tenant' \| fn`; `max` may be a function; a list applies every limit; `false` exempts (ADR-152) | global default |
| `idempotent: boolean` | Honors `Idempotency-Key` (replay, 422 on another body, 409 while running; ADR-058) | POST: on; other methods: off |
| `cache: { maxAge, vary }` | HTTP caching + ETag | off |
| `webhook: verifyWebhook(provider, secret)` | Signature + replay check, no login, no CSRF | none |
| `csrf: false` | Disable CSRF for server-to-server routes | on for cookie sessions |
| `timeout: '10s'` | 408 when exceeded | `30s` |
| `bodyLimit: '20mb'` | Largest request body for this route; 413 over it | app `bodyLimit` (1 MB) |

Plus every normal Elysia option (`body`, `query`, `params`, `response`, `detail`,
`beforeHandle`, …).

### Status codes

- POST returns **201** automatically when the route declares a single success response. A status the handler sets itself, `200` included, always wins (ADR-139).
- A handler returning `undefined` on DELETE returns **204**.
- Elysia's `status()` still works for anything else.

### `resource(table, options)`

CRUD in one call, from `@temenosjs/drizzle` (it queries a Drizzle table, so it is not in core —
ADR-028, ADR-031). Lives in `*.routes.ts`.

```ts
export const bookRoutes = resource(books, {
  access: { list: 'auth', view: 'auth', create: 'admin', update: 'admin', delete: 'admin' },
  hide: ['userId'],
  filter: ['available'],
  sort: ['title', 'createdAt'],
  search: ['title', 'author'],
  input: { create: BookCreate, update: BookUpdate },         // optional; default from table
}).post('/:id/retire', ...)                                        // extend like any Elysia instance
```

- Generates `GET /`, `GET /:id`, `POST /`, `PATCH /:id`, `DELETE /:id` with pagination, filters,
  search, validation, docs, 404/409/403/401.
- `access` values: `'public' | 'auth' | role | role[] | { owner: '<column>' } | (user, row) => boolean`.
- `operations: ['list', 'view']` limits which routes are generated. The excluded routes are not
  registered; the typed client still names them, so calling one is a 404 (ADR-031).
- The URL prefix is the table's name (`books` → `/books`) unless `prefix` says otherwise, and a
  column named by `{ owner }` is filled from the logged-in user instead of being an input.
- Any generated route is replaced by declaring the same method+path after it.
- `tmn eject <module>` rewrites a `resource()` into the equivalent plain routes + service code.
- Resource is a shortcut for simple tables, not the center of the framework.

## 8. Services

Plain objects. Other services, `db`, `mail`, `queue`… are imported.

```ts
export const loanService = {
  async borrow(user: User, input: LoanInput) {
    const member = await memberService.getByUser(user.id)
    return transaction(async () => {
      await memberService.assertCanBorrow(member.id)   // throws LoanError.LIMIT_REACHED
      const [loan] = await db.insert(loans).values({ ...input, memberId: member.id }).returning()
      emit(LoanCreated, { loanId: loan.id })
      await queue.add(sendReminder, { loanId: loan.id }, { at: daysBefore(loan.dueAt, 2) })
      return loan
    })
  },
}
```

- `mail`, `sms`, `storage`, `cache`, `queue`, `logger`, `http` are resolved from the app's registered
  plugins at call time, so tests and plugins can swap them. `cache` is more than a proxy (ADR-053):
  it has `wrap` and `increment`, falls back to a per-app memory cache, and never fails a call because
  the cache failed (`increment` excepted).
- Request context (user, requestId, tenant, active transaction) flows through
  `AsyncLocalStorage`. Services never take a request parameter. (overhead measured in Phase 0, ADR-006; re-measure with `wrk`/`oha` in Phase 1)
- Tests mock services with Bun's `spyOn` (they are plain objects).

## 9. Errors

### Built-in exceptions (same constructor shape)

`BadRequestException` 400, `UnauthorizedException` 401, `ForbiddenException` 403,
`NotFoundException` 404, `MethodNotAllowedException` 405, `NotAcceptableException` 406,
`RequestTimeoutException` 408, `ConflictException` 409, `GoneException` 410,
`PreconditionFailedException` 412, `PayloadTooLargeException` 413,
`UnsupportedMediaTypeException` 415, `ImATeapotException` 418, `MisdirectedException` 421,
`UnprocessableEntityException` 422, `InternalServerErrorException` 500,
`NotImplementedException` 501, `BadGatewayException` 502, `ServiceUnavailableException` 503,
`GatewayTimeoutException` 504, `HttpVersionNotSupportedException` 505.
Plus `HttpException(message, status, options?)` and the `HttpStatus` enum.

```ts
throw new NotFoundException()                       // message "Not Found"
throw new NotFoundException('Member not found')
throw new ConflictException('Duplicate', { cause: err, description: 'Phone exists' })
```

### Module errors

```ts
export const LoanError = errors({
  ALREADY_BORROWED: [409, 'This book is already on loan', { constraint: 'one_active_loan_per_book' }],
  LIMIT_REACHED:    [409, 'You can borrow at most 3 books'],
  OVERDUE_LOANS:    [409, 'Return your overdue books first'],
})
throw LoanError.LIMIT_REACHED()
throw LoanError.LIMIT_REACHED('Custom message', { details: { max: 3 } })
```

- Each entry becomes a subclass of the matching built-in exception (409 → `ConflictException`).
- `constraint`: when that DB constraint is violated, this error is thrown instead of the generic DB mapping.
- Codes are typed end to end: Eden clients see `error.value.code` as a union of possible codes.

### Response shape

```json
{ "statusCode": 409, "error": "Conflict", "message": "This book is already on loan",
  "code": "ALREADY_BORROWED", "requestId": "a1b2c3", "details": {} }
```

- Built-in exceptions get codes from their name: `NOT_FOUND`, `BAD_REQUEST`, …
- Validation: `400`, `code: "VALIDATION_FAILED"`, `fields: [{ path, message }]`.
- DB mapping (database plugin): unique → `409 DUPLICATE` (+ `field`), foreign key →
  `409 REFERENCE_ERROR`, not-null/check → `400 BAD_REQUEST`.
- Unknown errors → `500 INTERNAL_SERVER_ERROR`, generic message, full error logged with
  `requestId` and sent to the error tracker; stack included only in development.

### Automatic documentation of errors

| Route has | Documented automatically |
|---|---|
| body / query / params schema | 400 |
| `:id` param | 404 |
| login required / `role` | 401 / 403 |
| `rateLimit` | 429 |
| module `errors` / route `errors` | those codes |
| every route | 500 |

Thrown errors are **not** discovered by scanning code. Modules list them once.
- Error message translation (ADR-085, approved 2026-12-13): `createApp({ i18n: { default, locales, resolve? } })` translates the `message` of every error response by its `code` (catalog per language, `{placeholders}` from `details`), chosen from `Accept-Language` or `resolve(request, user)`; the response carries `Content-Language` and `Vary`. Error responses only: logs, `details`, `description` and validation field messages stay as written.

## 10. Validation and transformation

- Default schema library: **TypeBox via Elysia's `t`**. Alternative: **Zod** via a schema
  adapter (`validation: 'zod'` in `temenos.config.ts`) using Elysia's Standard Schema support.
  Verified in Phase 0 (ADR-008): needs Temenos's OpenAPI mapper; Eden types defaulted fields as required.
- Defaults (configurable): strip unknown input fields; coerce query/params; trim strings;
  filter responses through the response schema (removes fields not in it).
- Order: raw → coerce → clean/normalize → validate → handler.
- Output: `Date` → ISO string, `bigint` and Postgres `numeric` → string, money stored as integer paise.
- Common schemas: `Phone({ country: 'IN' })` normalizes to E.164; `Email` lowercases+trims;
  `IdParam` (uuid); `Pagination` (`page`, `limit` default 20 max 100); `DateRange`; `Money`.
- Helpers: `transform(schema, fn)` (custom field transform), `refine(schema, rules)` (cross-field
  rules, errors reported in `fields`),
  `listQuery(schema, { filter, sort, search, range })` (allowlisted `?filter[x]=`, `?sort=-createdAt`),
  `paginated(schema)` → `{ data, meta: { page, limit, total, totalPages } }`.
  `fromTable(table, { mode, omit, overrides })` (via `drizzle-typebox`) is in `@temenosjs/drizzle`:
  core stays free of any ORM (ADR-024, ADR-028).
- Schema flags: `pii: true` (redact in logs/error reports, include in data export/deletion),
  `encrypt: true` (encrypted at rest via `encrypted()` column), `secret: true` (env).
- No global response envelope; lists use `paginated()`.
- No runtime case conversion; Drizzle column naming handles camelCase ↔ snake_case.

## 11. Data

Database plugin contract (`Database`): client, `transaction`, `ping`, error classifier, migrate.
Providers: **Drizzle** (`@temenosjs/drizzle`; Postgres, with MySQL and SQLite/Turso via `/mysql`, `/sqlite`; any Drizzle Postgres client, so Neon, Supabase and PlanetScale's Postgres work), **Prisma** (`@temenosjs/prisma`, for Prisma 8 and 7; ADR-192), **Kysely** (`@temenosjs/kysely`), **TypeORM** (`@temenosjs/typeorm`, Postgres), **MikroORM** (`@temenosjs/mikro-orm`, Postgres), **Sequelize** (`@temenosjs/sequelize`, Postgres), **MongoDB** (`@temenosjs/mongodb`, contract only: no `resource()`, migrations or foreign-key errors), **Mongoose** (`@temenosjs/mongoose`, the same) and **DynamoDB** (`@temenosjs/dynamodb`; writes collected and sent at the end of `transaction()`, no rollback tests) (ADR-078, ADR-079, ADR-182, ADR-183). Features that need Postgres degrade with a plain message in `tmn doctor`.

```ts
// src/database/db.ts
export const db = database(drizzle({ client: new SQL(env.DATABASE_URL), schema }))
```

- `database()` makes `db` **transaction-aware**: inside `transaction()`, `db` uses the transaction.
- `database(primary, { replica })` (ADR-078, approved 2026-12-12) adds a read replica: outside `transaction()`, queries that only read (`select`, `selectDistinct`, `$count`, `query`, `selectFrom`) use `replica` until the request has written (any other call, or `transaction()`), then the primary; no request context means always the primary.
- `transaction(fn)` nests safely (savepoints) and integrates with the outbox.
- Column helpers (`@temenosjs/drizzle/columns`): `timestamps()`, `softDelete()` (auto-filtered),
  `version()` (optimistic locking), `money()`, `encrypted()`, `audited(table)`.
- `updateVersioned(table, row, changes)` → `409 STALE_VERSION` on concurrent change (from
  `@temenosjs/drizzle/columns`; resolves the app's database with `provider(Database)`).
- Audit log (ADR-158): `drizzle(db, { audit: auditTable() })`; `audit.record()` and the `*Audited()` writes add an entry
  (actor, API key, tenant, request id, ip, changed fields) in the change's own transaction. Plain writes are not recorded.
- `notDeleted(table)` filters a hand-written query of a `softDelete()` table; `resource()` and
  `paginate()` filter on their own.
- `paginate(table, query, { where, filter, sort, search, range })` (from `@temenosjs/drizzle`) applies
  what `listQuery` accepted, hides `softDelete()` rows, and returns the `paginated()` body.
- Seeds: `defineSeed`; test factories: `defineFactory` — both from `@temenosjs/drizzle`, which is
  where code that queries a Drizzle table belongs (ADR-028, ADR-032). Both take the `db` you
  wrapped with `database()`, so their writes join an open `transaction()`.
- `tmn db generate | migrate | seed | studio` delegate to the provider (drizzle-kit).
- `doctor` warns about dangerous migrations (dropping used columns, locking large tables).
- Multi-tenancy (ADR-078 follow-up, approved 2026-12-12): `createApp({ tenant })` finds the tenant of each request
  (`tenantFromHeader`, `tenantFromSubdomain`, `tenantFromUser`, or a function) and keeps it in the request context;
  `currentTenant()`, `withTenant(id, fn)` (jobs, scripts) and `requireTenant()` read and set it. A tenant id is
  letters, digits, `_` and `-`, up to 64 characters (`400 INVALID_TENANT` otherwise). Isolation is the database
  plugin's: `drizzle(db, { tenant: { rls, schema } })` sets a transaction-local Postgres setting (row-level security,
  with `tenantId()` and `tenantPolicy()`) and/or `search_path` (schema per tenant) at the start of each tenant's
  `transaction()`. Without a tenant, or outside `transaction()`, nothing is set and a tenant's tables show no rows.

## 12. Auth and authorization

Auth contract (`Auth`): `getSession(request) → { user, session?, tenant? } | null`, `roles(user)` (only
when roles do not live on the user), `cookieBased: boolean`, `claims(request)` (optional: the request
carries this provider's own credential). A session's `tenant` is the tenant the credential belongs to:
the request works for it, and a request for another tenant is `403 TENANT_MISMATCH` (ADR-131). A provider serves its own routes
(a login handler, `/api/auth/*`) through its plugin's `routes` field (§19), which runs at `.use()`
time — a contract method could not, because a provider registers on the first request (ADR-036).
Providers: **Better Auth** (`@temenosjs/better-auth`, mounts its handler at `/api/auth/*`; `dashboard: true` serves a page for managing users, ADR-162; `@temenosjs/better-auth/prisma` is its adapter for Prisma 8, ADR-192),
**JWT** (`@temenosjs/jwt`), **OAuth sign-in** (`@temenosjs/oauth`: Google and GitHub, signed-cookie session, the app's `onLogin` makes the user), **API keys** (`@temenosjs/api-keys`: hashed keys looked up through the app's own `find`; `tmn add api-keys` writes the table; several prefixes, and a key's tenant, scopes and data reach the request through `currentApiKey()`). `Auth` is the one contract that takes several providers (ADR-131): the first that `claims` a request answers alone, the others are asked in the order they were added until one finds a session, so Better Auth for browsers and API keys for scripts live in one app. [VERIFY Better Auth's current Elysia integration.]

- `user` is available and typed in every non-public handler (in public handlers it is `undefined` at run time, typed `undefined` in a public module and `never` on a route-level `public` (ADR-045);
  use `currentUser()` for the optional logged-in user, ADR-002); apps extend the type:
  `declare module 'temenos' { interface AuthUser { role: 'admin' | 'member' } }`.
- `role` route option; `access` in `resource()`.
- Ownership checks in services: plain `if` + `throw new ForbiddenException()`. A `policy()`
  helper may be added later for big apps (ADR required).

## 13. Background work

```ts
export const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))
emit(LoanCreated, { loanId })                                // after commit if inside transaction()
on(LoanCreated, async ({ loanId }) => { ... })               // listener

export const sendReminder = job('send-reminder', async (p: { loanId: string }) => { ... },
  { retry: { attempts: 3, backoff: 'exponential', delay: '1m' },
    onFailure: (p, error) => { ... } })                       // once, when the last try failed
await queue.add(sendReminder, payload, { at, key })          // key → queue.cancel(key)

export const dailySchedule = cron('daily-schedule', '0 6 * * *', async () => { ... },
  { timezone: 'Asia/Kolkata' })                              // runs once across servers (lock)
```

- Events inside a transaction are stored in an **outbox** (a table in the app's database, written in
  the same transaction) and delivered after commit; a relay re-delivers what a crash or a failing
  listener left behind (at least once, backoff, dead letter). See ADR-046. Delivered rows are deleted
  after 7 days, `createApp({ outbox: { keep } })` (ADR-155). `t.events.flush()` waits
  for delivery in tests.
- Event bus: in-process by default; cross-instance with Redis pub/sub.
- Queue contract (`Queue`): providers **pg-boss** (first; no Redis needed), **BullMQ**. `job()` needs
  no schema: the payload type is the handler's parameter. Retry policy (`attempts` counts every try)
  is passed to the provider on `add`/`process`. With no provider, jobs run from memory (ADR-047).
  Inside `transaction()` with an outbox store, `queue.add` goes through the outbox: stored with the
  data, queued after the commit, retried until the queue takes it (ADR-154). Without one it adds
  at once. A queue that does not answer never holds a request: a commit waits a second for it, and
  `bullmq({ timeout })` bounds a direct `queue.add` (ADR-155).
- `cron` runs once across instances: a queue schedule when a Queue provider is installed (exactly once
  per slot, retried), otherwise a per-instance timer behind the database lock (ADR-048). A Queue provider may leave `schedule` out (a broker with no scheduler, such as SQS or RabbitMQ): cron then uses the timer and lock as if there were no queue (ADR-079).
- `mail.queue` / `sms.queue` send in the background with retries (mail 5 tries with one idempotency key, SMS 3 tries); with no
  queue installed they send from memory (ADR-049). Mail templates are `mailTemplate()` objects over
  React Email; with no Mail provider, outside production, `mail.send` prints to the log.
- Distributed locks: Postgres advisory locks by default, Redis when installed.

## 14. Service contracts and providers

| Contract | Methods (minimal) | Providers | Built on top by the framework |
|---|---|---|---|
| `Mail` | `send({ to, subject, html \| template, props })` | Resend, SendGrid, SES, Postmark, Mailgun, Brevo, SMTP (ADR-169) | `queue`, React Email templates, dev preview, test fake |
| `Sms` | `send({ to, template, variables })` | MSG91, Twilio | `queue`, dev print, test fake, phone redaction |
| `Push` | `send(device, message)` returning `{ id?, gone? }`; optional `accepts(device)`, `publicKey` | Web Push (`@temenosjs/web-push`), Firebase (`@temenosjs/fcm`) | `notify`: devices per person, a job per device with retries, devices that are gone are forgotten, test fake (ADR-159) |
| `Storage` | `put, get, delete, signedUrl, presignUpload` | local (default), S3-compatible (Bun S3) | upload checks, `files` table, orphan cleanup |
| `Cache` | `get, set, delete` (+ TTL); optional `increment`, `incrementBy`, `count` | memory (default), Redis | `cache.wrap`, `cache.increment`, shared rate limits and webhook replay store |
| `Queue` | `add, process, cancel`; optional `schedule`, `inspect` (ADR-160) | pg-boss, BullMQ, SQS, RabbitMQ | jobs, cron, retries, outbox delivery |
| `ErrorTracker` | `capture(error, context)` | Sentry | 500s reported with requestId/user/route |
| `Search` | `ensureIndex`, `upsert`, `remove`, `query` (words, filter, sort, page, facets) | memory (default, dev and tests), Meilisearch, Typesense | `defineIndex`, `search`, `indexOn`/`removeOn` fed from events (so from the outbox), one portable filter language (ADR-081) |
| `Payments` | `checkout` (hosted page), `get`, `refund`; optional `subscriptions` (`start`, `get`, `change`, `cancel`, `uncancel`, `manage`) | Stripe (Checkout, Billing), Razorpay (Payment Links, Subscriptions), Paddle (Billing), and without subscriptions PayPal, Mollie, Cashfree and Paystack (ADR-170), alone or together; none by default | `payments`, `definePlans`, `subscriptions`; the plugin mounts a verified webhook route and emits `PaymentSucceeded`/`PaymentFailed`/`PaymentRefunded` (ADR-082) and `SubscriptionChanged`/`SubscriptionPaid`/`SubscriptionPaymentFailed` (ADR-156) |
| `Ai` | `generate(request)`; optional `stream` | Anthropic, OpenAI; none by default (`fakeAi` in tests) | `ai.generate` (schema-checked JSON answers, timeout, `AiError`), `ai.stream` (SSE with `yield*`), token metrics and spans (ADR-119) |
| `Flags` | `evaluate(name, context, fallback)` returning a boolean, string, number or nothing | environment variables (default, no plugin), PostHog, LaunchDarkly (ADR-161), memory (tests) | `defineFlag`, `flags.enabled/value`; unknown or failing means the declared default (ADR-083) |
| `Realtime` | `publish(message)`, `subscribe(channel, handler)`, optional `recent(channel)` | in-process (default; one instance), Redis (`@temenosjs/redis`, ADR-124) | `defineChannel`, `realtime.publish/stream`; SSE, `Last-Event-ID` replay of the last 100 messages per channel for 5 minutes, targeting by user or tenant (ADR-084, ADR-124) |
| `Tracing` | `startRequest(name, { headers })`, `span(name, options, fn)`, `inject(headers)`, `active()` | OpenTelemetry | server span per request, client span per `http` try (sends `traceparent`), `transaction()` and job spans, `traceId`/`spanId` in log lines; no provider, no cost (ADR-080) |
| `Database`, `Auth` | see §11, §12 | Drizzle; Better Auth, JWT | see §11, §12 |

Rules: contracts stay **minimal**; later additions are **optional** methods with framework
fallbacks; breaking changes ship as a new contract version alongside the old.
Redis failure defaults: cache → skip; rate limit → allow (configurable); webhook replay → this instance's memory; locks → don't run; events → local only. Locks and event pub/sub over Redis are not built yet (Postgres advisory locks and in-process events stay).

## 15. File uploads

```ts
body: t.Object({ file: t.File({ type: ['application/pdf', 'image/jpeg'], maxSize: '5m' }) })
const stored = await storage.put(body.file, { folder: 'covers', private: true, owner: { type: 'member', id } })
```

Defaults: real type check from file bytes (Elysia checks `t.File` bytes itself; `storage.put` checks again with its own sniffer, ADR-051), random keys, size
limits (route + global), private + signed URLs, opt-in EXIF stripping (`stripMetadata`), `pii` files encrypted (`pii: true`),
one app-wide virus-scan hook (`createApp({ storage: { scan } })`, ADR-052). Large files: `storage.presignUpload` → client uploads directly →
confirm route. `files` table records metadata; scheduled orphan cleanup. 413/415 via the built-in exceptions.

## 16. Security defaults

- Headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, HSTS in production, strict CSP on API responses,
  `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin` (files from
  `/_storage`: `cross-origin`), `Origin-Agent-Cluster: ?1`, `X-DNS-Prefetch-Control: off`,
  `X-Permitted-Cross-Domain-Policies: none`, `X-XSS-Protection: 0` (ADR-151).
- CORS from env (`security.cors.origins`, origins only); refuses `*` + credentials in production.
- CSRF: automatic for cookie-based auth (Origin, else Referer, check against the API's own origin,
  by `Host` or the first `X-Forwarded-Host` (ADR-181),
  and the allowed origins on state-changing requests that carry a cookie → `403 CSRF_REJECTED`);
  off for bearer tokens; `csrf: false` per route or `security: { csrf: false }`. The provider sets
  `SameSite` on its own cookie.
- Rate limiting: 300/min per IP on by default; per-route `rateLimit` replaces it; `by: 'ip' | 'user' |
  'apiKey' | 'tenant' | (req) => name | null` (anyone without one counted by address); `max` a number
  or `(req) => number` (plan budgets; `Infinity` skips); a list applies every limit, in order, and a
  refusal stops the count; `algorithm: 'fixed' | 'sliding'` (sliding reads the previous window with
  the optional `Cache.count`, else falls back to fixed) (ADR-152);
  `429 RATE_LIMITED` + `Retry-After` and `RateLimit-*` headers; memory store, or the app's `Cache` provider
  (`increment`) when one is installed, so limits hold across instances (ADR-053).
  `trustProxy` (`false` | `true` = 1 | n proxies, counted from the right of `X-Forwarded-For`; default
  from `TRUST_PROXY`) for the real client IP; ignored by default so it cannot be spoofed. Production
  warns once when `X-Forwarded-For` arrives with it off; `tmn doctor` checks deployment files; k8s and
  helm output set `TRUST_PROXY=1` on the edge. `@temenosjs/better-auth` limits its login, sign-up,
  reset and code routes per address and per account. App limits with `always: true` also count on
  routes with their own; `404`s count against the app limits; `{ concurrent, by? }` caps requests in
  flight (per process, `429 CONCURRENCY_LIMITED`); `cost` units per request (optional
  `Cache.incrementBy`); `rateLimitFallback: 'memory' | 'allow' | 'refuse'` when the cache fails
  (default memory); `/metrics` counts refusals by route and limit.
- `temenos/crypto`: `hash/verify` (Bun.password, argon2id), `encrypt/decrypt/reencrypt` (AES-256-GCM,
  `ENCRYPTION_KEY` from env, old keys in `ENCRYPTION_KEYS_PREVIOUS`, stored values name their key).
- Webhooks: `verifyWebhook(provider, secret | secret[], { tolerance? })` as a route's `webhook`
  option checks the signature on the raw body, then the timestamp window, then replay. Providers:
  `stripe`, `github`, `razorpay`, `paypal` (certificate; the secret is the webhook id), `paddle`,
  `paystack`, `cashfree`, `standard` (Standard Webhooks / Svix / Resend). `401` with
  `INVALID_SIGNATURE`, `WEBHOOK_EXPIRED` or `WEBHOOK_REPLAYED`; implies public and `csrf: false`.
- Outgoing webhooks (`@temenosjs/webhooks`, ADR-157): `webhooks({ store, events })` sends every `emit` of a
  listed event to the endpoints of its tenant (or `webhookEvent({ owner })`), signed as Standard
  Webhooks, from a delivery table that is also the queue and the log: ten tries in three days, endpoints
  switched off after five days of failure. Public `https` addresses only, connected by the checked IP.
  `webhookRoutes()` is the opt-in self-service API.
- Body size limit (413, from `Content-Length` before the body is read), request timeout (408),
  idempotency keys.

## 17. Operations

- `/health` (process up), `/ready` (DB + plugins' health checks), `/metrics` (Prometheus format:
  rate, latency histogram for p95/p99, errors per route, in-flight, process figures, the app's own
  `metrics.counter/gauge/histogram` (ADR-120) and AI token counts; DB pool, connection waits and timeouts, and job queue depth, ADR-132; query time, slow and repeated queries, event loop delay, ADR-191). `/heap` and `/heap/snapshot` (off; always need a token, ADR-191). Protected/disabled via `createApp({ ops })` (ADR-056).
- JSON logs with `requestId`, method, path, status, duration, user id; PII + secrets redacted. Readable lines in a terminal outside production (`format`, `LOG_FORMAT`), `LOG_LEVEL`, `levels` per module/plugin/job, `setLogLevel(app, level, part?)` at runtime, request lines `requests: false | { sampleRate, slowMs }`, plugins read lines with `onLog`, `opentelemetry({ logs: true })` exports them (ADR-153).
- Warnings on by default (ADR-191): `slow query` and N+1 (`logger.queries: false | { slowMs, repeated }`; database plugins report through `queryStarted(statement)`), and a blocked event loop with the requests or jobs behind it (`logger.blockedMs`).
- Graceful shutdown: stop accepting, finish in-flight, stop jobs, close plugins in reverse order.
- `http` client: timeouts, retries with backoff, requestId forwarding; `circuitBreaker(fn, opts)` (ADR-059).
- Error tracking (Sentry plugin), tracing (`Tracing` contract; OpenTelemetry plugin, ADR-080),
  `Server-Timing` header per request phase (`@temenosjs/server-timing`, ADR-149).
- Job dashboard (`@temenosjs/jobs-dashboard`, ADR-160): a page for operators at `/admin/jobs`, closed
  until `allow` or `password` says who may open it.
- Maintenance mode (503) (later).

## 18. OpenAPI and Eden

- Built on Elysia's official OpenAPI plugin (`@elysiajs/openapi`) (name and options verified in Phase 0, ADR-008).
- Automatic: module tags, auth security scheme + 401/403, error responses (§9), named component
  schemas, `pii` fields marked, hidden routes (`detail: { hide: true }`).
- `tmn openapi` writes the spec to a file.
- Plugins whose routes the app cannot describe (one catch-all handler) add theirs with
  `definePlugin({ openapi })`; what the app documents wins (ADR-107). `@temenosjs/better-auth`
  lists Better Auth's routes this way when Better Auth's `openAPI()` plugin is on.
- Eden: `export type App = typeof app` must give fully typed routes, including `resource()` and
  plugin routes, and typed error codes. **This is the most important type guarantee.**
- Sites (ADR-181): `tmn client <folder>` connects a Next.js, TanStack Start, Astro, SvelteKit, Nuxt,
  React Router, SolidStart or Vite site. `temenos/frontend` has `apiClient<Api>()` (typed calls, from
  the browser through the site's `/api`, from the server directly as the visitor), `apiProxy()` (that
  `/api` route), `unwrap()`, `ApiError` and `isApiError()`. The types are written to a file that
  imports nothing (`clients` in `temenos.config.ts`), kept current by `tmn dev`.

## 19. Plugins

One API for integrations, official features and community plugins.

```ts
export const razorpay = definePlugin({
  name: 'razorpay',
  temenos: '^1.0',                                 // checked at startup
  options: t.Object({ currency: t.String({ default: 'INR' }), prefix: t.String({ default: '/payments' }) }),
  env: { RAZORPAY_KEY_ID: t.String(), RAZORPAY_KEY_SECRET: t.String({ secret: true }) },
  provides: undefined,                             // or a contract, e.g. Sms
  tables: [razorpayPayments],
  events: { PaymentCaptured },
  routes: (options) => razorpayRoutes(options.prefix),
  jobs: [reconcilePayments],
  health: () => razorpayService.ping(),
  setup: (ctx) => {}, onStart: (ctx) => {}, onStop: (ctx) => {},
  commands: [],                                    // CLI commands
  openapi: (options) => ({ paths: {}, components: {}, tags: [] }), // API reference additions (ADR-107)
})
app.use(razorpay({ currency: 'INR' }))
```

- Every field optional. A plugin is an Elysia plugin plus Temenos metadata.
- A provider lists the contract in `provides` and registers its implementation with
  `ctx.provide(Contract, implementation)` in `setup` (ADR-018). One provider per contract, except
  `Auth` (ADR-131) and `Payments` (ADR-156).
- `ctx.onLog(sink)` in `setup` receives every log record the app writes (after levels and
  redaction), for plugins that ship logs (ADR-153).
- Start order is `.use()` order (`setup`, then `onStart`, per plugin); `onStop` runs in reverse. Start
  happens on `listen` or the first request. Options are `Partial<Static<schema>>` at the call site
  (defaults and required options are checked at startup); unknown options are rejected.
- `tables`, `events`, `commands` are stored with the plugin now and connected in Phases 2, 4 and 6;
  per-route disabling/overriding (`routes: { webhook: false }`) waits for route naming (Phase 2).
- Namespacing: routes under the plugin prefix, tables prefixed, error codes and event names
  prefixed with the plugin name.
- Users can change prefix, disable routes (`routes: { webhook: false }`), override routes.
- `tmn add <plugin>` shows routes/tables/env/events it adds before installing; registers it in
  `app.ts`; adds env to `.env.example`.
- Plugin package: same 4-file module structure + `src/index.ts`; `temenos` and `elysia` as
  **peerDependencies**; keyword `temenos-plugin`.
- `testApp(createApp().use(plugin()))` + shared **contract test suites** for providers: `temenos/testing/contracts` has
  `cacheContract`, `mailContract`, `smsContract`, `pushContract`, `notificationStoreContract`, `storageContract`, `queueContract` and
  `startProvider` (ADR-054); Auth, Database and ErrorTracker suites come with their providers.
- `tmn new plugin <name>`, `tmn plugin check`.
- **The plugin API is the most important API to keep stable.** Strict semver, type tests. From 1.0: plugin
  definitions and provider interfaces only gain optional members in a minor; a new required member is a
  new `Contract.version` and a major (API-REVIEW §8, ADR-096).

## 20. Testing

```ts
const t = testApp(app, { database: 'rollback', overrides: [[Razorpay, fake]] })
const res = await t.as(member.userId).loans.post({ bookId })
expect(res.error?.value.code).toBe('ALREADY_BORROWED')
expect(t.sms.sent).toHaveLength(1); await t.events.flush(); t.queue.scheduled(sendReminder)
```

- `database: 'rollback'`: each test in a rolled-back transaction on a real Postgres. Requests join
  it on their own; `await t.ready()` first so the test body does too, and factories and seeds are
  undone with everything else (ADR-032).
- Mail, SMS, queue, storage, cache are in-memory fakes automatically.
- `t.as(userId)` → typed Eden client logged in as that user; `t.users.create({ role })`.
- `t.time` helpers, `t.webhooks.<provider>()` signs payloads, `t.request` for raw requests.
- `testModule(routes, { user, overrides })` for fast route tests without the full app.
- Factories: `defineFactory(db, table, ({ seq, fake, user }) => ({...}))`, `.create`, `.createMany`, `.reload`, `.build`.

## 21. CLI (`tmn`)

| Command | Purpose |
|---|---|
| `tmn new <app>` | prompts: database (postgres, mysql, sqlite), auth (better-auth, jwt, oauth, api-keys), queue (pg-boss, bullmq), cache (redis, memcached), mail (resend, sendgrid, ses, postmark, mailgun, brevo, smtp), validation (typebox/zod), docs; every other provider is `tmn add <plugin>` (ADR-086) |
| `tmn gen module <name>` | 4 files + registers in `app.ts` |
| `tmn gen resource <name>` | 4 files with `resource()` from the table |
| `tmn gen job\|event\|error\|guard` | adds to the right file |
| `tmn add <plugin>` / `tmn remove <plugin>` | install/uninstall with preview |
| `tmn eject <module>` | resource → plain routes + service |
| `tmn dev` / `build [--binary]` / `start` / `test` | run, build (`bun build --compile`), test |
| `tmn routes` | every route: method, path, auth/role, schemas, errors, source (module/plugin/resource) |
| `tmn doctor` | env, DB, migrations, module rules, Elysia/plugin version compatibility, circular imports, shared state (cache), providers for the services the code calls (payments, search, realtime) |
| `tmn graph` | module/service dependency graph |
| `tmn openapi` | export spec |
| `tmn client <folder>` / `tmn client [--check]` | connect a site (its kit's client and `/api` route) / write or check the API's types for connected sites (ADR-181) |
| `tmn db generate\|migrate\|seed\|studio` | from the database plugin |
| `tmn new plugin <name>` / `tmn plugin check` | plugin authoring |
| `tmn eject templates` | customize generator templates |
| `tmn upgrade [--codemods]` | apply codemods shipped with a release (shows a diff first) |
| `tmn ai install` / `tmn ai update` | add or refresh the AI kit (§22) in a project |
| `tmn mcp` | start the Temenos MCP server for AI agents (§22) |
| `tmn mail [render <name>]` | from `@temenosjs/react-email` (`tmn add react-email`, development only): list mail templates, print one rendered; `tmn dev` serves a preview page (ADR-150) |
| `tmn env [set\|unset]` | from `@temenosjs/devtools` (`tmn add devtools`, development only): every env variable with owner, type, source; edits go to `.env.local` (`design/DEVTOOLS.md`) |

Development tools (ADR-094) are listed in `tools` of `temenos.config.ts` by package name, never in
app code; `tmn` imports them only for their own commands and `tmn dev`, which runs their `dev` hook
and gives it `restart()`.

Every command supports `--json` output and non-interactive flags, so AI agents and scripts
can drive it without prompts.

Generators edit `app.ts` safely (AST-based) and refuse when they can't understand the file.

## 22. AI-assisted development (the AI kit)

Temenos is built to be used *by* AI coding agents as well as people. Any agent — Claude
(Claude Code, claude.ai), OpenAI Codex, Cursor, Gemini CLI, Copilot or others — should be able
to create a complete Temenos project from a description and keep growing it correctly.

The kit is plain files, so it works with any agent, plus an MCP server for agents that support it:

| Piece | What it is | Who reads it |
|---|---|---|
| `AGENTS.md` | Project instructions: structure, the 4-file rule, commands, conventions, "do/don't" | Any agent that follows the AGENTS.md convention (Codex, Cursor, many others); `CLAUDE.md` contains `@AGENTS.md` so Claude reads the same file |
| `.agents/skills/*/SKILL.md` | Step-by-step skills (format below); mirrored/linked into `.claude/skills/` | Agents with skill support load them automatically; `AGENTS.md` lists them so every other agent can open them as plain markdown |
| `llms.txt` / `llms-full.txt` | The docs condensed for AI (served on the docs site and shipped in the package at `node_modules/temenos/llms.txt`) | Any agent, offline, matching the installed version |
| `tmn mcp` | MCP server exposing CLI operations as tools: `gen_module`, `gen_resource`, `add_plugin`, `routes`, `doctor`, `openapi`, `db_migrate`, `run_tests` (all return JSON) | Any MCP-capable agent |
| `--json` + flags on every CLI command | Deterministic, prompt-free CLI | Agents without MCP |

### Skills shipped in the kit

| Skill | Use |
|---|---|
| `temenos-new-app` | From a plain-language description to a running, tested app: clarify requirements, plan modules and plugins, `tmn new`, generate modules, implement services/routes/schemas, migrations, tests, run `doctor` |
| `temenos-feature` | Add or change a feature in an existing app: decide module vs plugin, generate, implement in the 4 files, errors, events/jobs, tests, docs |
| `temenos-plugin` | Write, test and publish a Temenos plugin (feature or contract provider) |
| `temenos-upgrade` | Upgrade Temenos/plugins: read changelog, run codemods if provided, fix, `doctor`, tests |
| `temenos-debug` | Diagnose failing requests/tests: `tmn routes`, `doctor`, logs with requestId, common errors table |

Rules for the kit:
- The kit is **versioned with the package**: `tmn ai update` refreshes it to match the installed
  `temenos` version, so agents never follow outdated APIs.
- Skills tell agents to verify against `node_modules/temenos` (types, `llms.txt`) before writing code.
- Skills never publish, deploy or run destructive DB commands without the user's confirmation.
- `tmn new` installs the kit by default (`--no-ai` to skip). Plugins may ship their own skill
  (`skills/` folder in the plugin package), installed by `tmn add`.

## 23. Packaging (npm)

- Monorepo, Bun workspaces. Packages: `temenos` (core + CLI + subpath exports),
  `@temenosjs/<plugin>` for each official plugin.
- Publish built JS (`bun build --target bun --format esm`) + `.d.ts` (`tsc --emitDeclarationOnly`
  or a library bundler) — not raw `.ts`.
- `exports` map with `types` first; `files: ["dist"]`; `engines.bun`; `bin: { tmn, temenos }`.
- `elysia` (and `temenos` for plugins) as **peerDependencies**.
- Versioning with Changesets; CI publish with npm provenance.

## 24. Explicitly out of scope

- DI containers, `inject` lists, `.mount()`, decorators, classes as the main abstraction.
- Request-scoped services (request context via AsyncLocalStorage + Elysia `derive` instead).
- Query methods added to tables (users write normal Drizzle).
- Automatic scanning of thrown errors.
- Single-file modules.
- Runtime case conversion; global response envelopes.
- Node.js runtime support (until requested).
- Example/reference apps in the repo. Features are proven with test fixtures inside the test suite.

## 25. Later (only when needed)

Multi-tenancy, WebSockets helpers, API versioning, GraphQL plugin, microservice transports,
CQRS package, OpenTelemetry, feature flags, secrets-vault env providers,
cursor pagination, i18n of error messages, admin/ops dashboard, DPDP data export/deletion helpers,
custom names for Temenos (project brand + company distributions — deferred, see ADR-001).

## 26. Open questions (resolve in Phase 0, record ADRs)

1. Do Elysia macros give fully typed custom route options (`role`, `public`, `errors`, …) and do
   they compose with Eden? If not, fallback: options inside `detail` or `beforeHandle` helpers.
2. Do Eden types survive `routes()`/`resource()`/plugin factories without `any`?
3. Can error schemas per status be injected into routes' `response` so Eden types error codes?
4. Does Elysia apply response transforms/encoding as needed (Date, field filtering), or must
   Temenos do it in `mapResponse`?
5. AsyncLocalStorage overhead per request on Bun. **Budget: < 10 µs per request over plain Elysia
   on an empty handler**, measured with `bench/wrk.sh` (ADR-029 restated this from "< 3 % throughput
   loss": a percentage is the wrong shape for a fixed cost — the same 5 µs is 50 % of a 10 µs handler
   and 0.5 % of a 1 ms one). Measured 2026-12-10: 4.7 µs GET, 5.4 µs validated POST.
6. TypeBox custom keywords (`pii`, `encrypt`) retained through Elysia and OpenAPI?
7. Zod: Standard Schema validation + OpenAPI conversion quality.
8. Where jobs/listeners register: with `.use()` (ADR-009).
