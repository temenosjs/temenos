# Decisions

Format: see `.claude/skills/temenos-build/references/templates.md`.

## ADR-000: Starting decisions
- Date: 2026-12-09
- Status: accepted (by owner)
- Decision: Temenos is an opinionated backend framework on Bun + Elysia, Bun only, MIT license.
  Plain-object services with imports (no DI container, decorators or inject lists). Fixed
  Fixed structure: every module has routes, service, schema and test files. One way to
  add anything: `.use()`; plugins via `definePlugin`. Ships an AI kit for any coding agent.
  Clean framework repo: no example or reference apps; test fixtures only.
- Consequences: see design/DESIGN.md.

## ADR-001: Users can give Temenos their own name — deferred
- Date: 2026-12-09
- Status: deferred (by owner) — not in 1.0; revisit after 1.0
- Idea: (1) project brand — `brand: { name, cli }` in temenos.config.ts so `acme gen module …`
  works; (2) company distributions — `defineDistribution` packages that re-export Temenos with the
  company's name, CLI, plugins, defaults, templates and AI rules.
- Constraints if picked up: Temenos stays installed underneath (plugins depend on `temenos`; npm
  aliases break them); the real name stays visible (`--version`, doctor, AGENTS.md); keep the MIT
  notice.
- For now: nothing to build. Avoid hard-coding the CLI name in many places, so this stays easy later.

## ADR-002: Route options as Elysia macros (Spike 1, DESIGN §26.1)
- Date: 2026-12-09
- Status: accepted (by owner, 2026-12-09), including `currentUser()`
- Context: can `role`, `public`, `errors`, `rateLimit` be typed route options that compose through
  `.use()`? Spike code: `spikes/macros/` (runtime tests + `tsc` type tests, Elysia 1.4.32).
- Findings (all verified by tests in the spike):
  1. Object/function macros (`.macro({ role: (r) => ({ beforeHandle }) })`) give fully typed route
     options: `role` is checked against the role union, `rateLimit` shape is enforced, typos fail.
     `errors` accepts a typed value (documentation-only; typed responses are Spike 3).
  2. Macro hooks work in plugins and through `.use()` into a root app.
  3. **Login-by-default cannot be a guard-level macro.** Guard/global hooks run before route-level
     macro hooks, and hooks from guard and route stack instead of overriding, so a route-level
     `public: true` cannot cancel a default `auth` guard (tried: global onBeforeHandle reading a
     marker, `auth: false` override, `public` expanding to `auth: false`: all 401 on public routes).
  4. Working approach: `routes()` registers one **local** `onBeforeHandle` that looks the current
     route up in the instance's `routes` (cached per method+path) and skips the 401 when the
     `public` marker (`detail.security: []`) is present. Needs `app.routes` / `ctx.route`, so it
     lives in `src/elysia/`. A `scoped` hook leaks into sibling modules and breaks them; keep it local.
  5. Typing: a scoped `resolve` typing `user: User` is non-null on private routes. A macro cannot
     widen it to `User | null` on public routes (stays `User`, a type lie). It *can* override the
     type: `public` sets `user: undefined`, so misuse is a compile error.
  6. Test gotcha: `app.handle(new Request('http://x/…'))` returns 404 for a dotless host such as
     `x`; fixtures must use `http://localhost/…`.
- Decision: implement as in findings 3–5.
- Needs approval (public behaviour): in a `public` route's handler, `ctx.user` is typed
  `undefined`; to read an optional logged-in user there, use `currentUser()` from the request
  context (typed `AuthUser | null`). DESIGN §12 says `user` is typed in every *non-public*
  handler, so this is consistent with it, but `currentUser()` is not in §3 yet.
- Consequences: DESIGN §7/§12 to mention `currentUser()` once approved; `routes()` implementation
  in Phase 1 follows `spikes/macros/default-auth5.ts`.

## ADR-003: Eden types through `routes()` and generic factories (Spike 2, DESIGN §26.2)
- Date: 2026-12-09
- Status: accepted (internal; no public API change)
- Context: do Eden types survive `routes()`, a `resource()`-style generic factory, extension with
  `.post(...)` after the factory, and `.use()` into a root app? Spike: `spikes/eden/`.
- Findings:
  1. `routes()` (a prefixed `Elysia` with a macro) and chaining keep exact Eden types: params,
     body, response unions, wrong bodies and unknown routes are compile errors. Type tests assert
     `Eq<…, exact type>` plus `IsAny<…> = false`, so they fail on `any`.
  2. A generic factory taking TypeBox schemas and building the chain inline **fails declaration
     emit** (`TS7056: inferred type exceeds the maximum length`), which would break the published
     `.d.ts`. Fix: give the factory a hand-written return type,
     `Elysia<Prefix, …, CreateEden<`${Prefix}/…`, {get:{…}}> & …>` (`CreateEden` is exported by
     elysia), with the handlers cast internally (`as any`, with a reason comment). Eden types stay
     exact and the chain can still be extended after the call (`resource(...).post('/:id/deactivate')`).
  3. Cost: the hand-written type must match the runtime routes. Every generic factory ships a
     runtime test that calls each declared route through Eden (spike: `factories.test.ts`).
  4. Use the object-schema type from Elysia's own `t` (`ReturnType<typeof t.Object>`), not an
     import from `@sinclair/typebox`, which can resolve a different copy (symbol mismatch).
- Decision: `resource()` and any other generic factory use explicit hand-written return types
  (kept in `src/elysia/`) plus a runtime/type parity test. `routes()` needs no special typing.
- Consequences: Phase 2 `resource()` carries a maintained `Resource<…>` type; DESIGN unchanged.

## ADR-004: Typed error codes in `response` (Spike 3, DESIGN §26.3)
- Date: 2026-12-09
- Status: accepted (internal; no public API change)
- Context: can per-status error schemas make Eden's `error.value.code` a union and appear in
  OpenAPI? Spike: `spikes/errors/` (Elysia 1.4.32, Eden 1.4.9, openapi 1.4.17).
- Findings:
  1. A `response` map with a `t.Union` of `{ code: t.Literal(...) , … }` per status gives Eden
     `error.status === 409` → `error.value.code: 'ALREADY_BORROWED' | 'OVERDUE_LOANS'` (exact; type test also
     proves a wrong literal is rejected and `data` stays the success type).
  2. A **macro can inject those error statuses** (`macro({ x: { response: { 409: … } } })`); they
     merge with the route's own single `response` schema (treated as 200) in Eden types and appear
     in OpenAPI next to the 200. So `errors` (module and route) can be a macro, no wrapper needed.
  3. Runtime: **throwing** an exception handled by `onError` returns the right status with
     macro-injected schemas. Returning `status(409, …)` from a handler is not reliable when the
     error statuses come from a macro/guard together with a route-level `response`: observed 200
     instead of 409 in one configuration, 409 in another. Do not use `status()` for errors in
     framework code; errors are thrown (matches DESIGN §9), and tests cover it.
  4. Error schema bodies are documentation/typing only; thrown errors are not validated against
     them (expected).
- Decision: the `errors` option is a macro that injects per-status union schemas
  (`code` literal union per status, plus the standard fields) into `response`; the global error
  handler produces the bodies. Automatic 400/401/403/404/429/500 documentation (DESIGN §9 table)
  uses the same mechanism.
- Consequences: DESIGN unchanged. Phase 1 implements `errors` per this ADR with a fixture type
  test and an OpenAPI snapshot.

## ADR-005: Response defaults — what is native, what needs `mapResponse` (Spike 4, DESIGN §26.4)
- Date: 2026-12-09
- Status: accepted (internal; no public API change)
- Context: DESIGN §7/§10 promise ISO dates, response field filtering, 201 on POST, 204 on empty
  DELETE. Spike: `spikes/responses/` (Elysia 1.4.32), tests assert every claim below.
- Findings:
  1. **Date → ISO is native.** Plain JSON output serializes `Date` as ISO-8601. With a response
     schema use `t.Date()` (the handler returns a `Date`, the wire has an ISO string; Eden types
     the field as `Date`). `t.String({ format: 'date-time' })` rejects a `Date` object (422), so
     `temenos/schemas` must expose date fields as `t.Date()`-based.
  2. **Field filtering is native.** With a response schema, extra fields (e.g. `passwordHash`)
     are stripped, for objects and arrays, by default. Nothing for Temenos to build.
  3. **201 on POST and 204 on empty DELETE are not native** (POST gives 200, `undefined` gives
     200 with empty body). Implemented as a global `mapResponse` (`spikes/responses/defaults.ts`);
     explicit `status(202, …)` is respected, a handler cannot force 200 on POST (known edge case,
     documented; lifted by ADR-139).
  4. **Do not set the status in `onAfterHandle`.** Changing it to 201 there makes Elysia look up
     a `201` response schema, find none and skip validation and filtering, so secret fields leak.
     `mapResponse` runs after validation and filtering, so it is safe.
  5. Eden types still declare the success status as 200 while POST returns 201; Eden treats any
     2xx as `data`, so clients are unaffected.
- Decision: rely on Elysia for Date and filtering; ship the `mapResponse` defaults in
  `src/elysia/`, with a regression test that a POST response never leaks fields not in the schema.
- Consequences: DESIGN unchanged; Phase 1 "Response defaults" task shrinks to the `mapResponse`
  plus `t.Date()`-based schemas.
- Shipped (Phase 1): `src/elysia/response.ts`, installed by `createApp()`; a POST that fails
  validation stays 400; a POST leak regression test covers filtering.

## ADR-006: Request context with AsyncLocalStorage (Spike 5, DESIGN §26.5)
- Date: 2026-12-09
- Status: accepted (internal; no public API change). The < 3 % target is **not proven**, see below.
- Context: DESIGN §4/conventions want one AsyncLocalStorage store (`requestId, user, tenantId, tx,
  outbox`) readable anywhere (`currentUser()`, logger, transactions). Spike: `spikes/als/`
  (`context.ts`, `context.test.ts`, `micro.ts`, `server.ts`/`load.ts`/`bench.sh`), Bun 1.4.5,
  Elysia 1.4.32, 8-core Linux box shared with other work.
- Findings (behavior, tested):
  1. `storage.enterWith(ctx)` in `onRequest` makes the context visible in the handler, across
     `await`s, in `afterHandle`, `onError` and `onAfterResponse`. 50 concurrent requests with
     different delays never see each other's context. Wrapping the handler chain is not needed.
  2. A nested `storage.run({ ...ctx, tx }, fn)` overrides `tx` for the callback only; the outer
     context is unchanged afterwards (this is how `transaction()` will work).
  3. Outside a request `getStore()` is `undefined`; `currentContext()` throws a clear error.
     Jobs/scripts create their own context with `storage.run`.
- Findings (performance, **noisy**):
  1. End-to-end over a socket (fetch load generator, server on one core) varies ±30 % within a
     single mode (e.g. 36k–69k rps), so it cannot resolve a 3 % difference; its medians
     (–14 % to –24 % GET, –8 % to –14 % POST) are not trustworthy.
  2. In-process `app.handle()` loops, paired per round (median of per-round ratios, 15 rounds,
     one pinned core), still have about ±5 % noise but are consistent on these points:
     the cost of `enterWith` with a fresh context object is within noise (+2.6 % GET, –1.5 %
     validated POST vs plain Elysia); a bare empty `onRequest` hook is also within noise;
     `crypto.randomUUID()` per request is the one measurable cost (–6 % GET, –3.6 % POST).
  3. Reading the store in the handler adds about 1–3 %.
- Decision: use `enterWith` in `onRequest` (adapter in `src/elysia/`), a small fixed-shape
  context object, and a cheap request id (use the incoming `x-request-id` when present, else a
  short non-UUID id). Do not wrap handlers.
- **Superseded in part by ADR-029 (2026-12-10):** the "< 3 %" target is replaced by a budget of
  < 10 µs per request, and the numbers below came from a load generator that was itself the
  bottleneck. See `design/BENCHMARKS.md`.
- Open: the 3 % target is only demonstrated for the validated POST with a cheap id, within noise;
  hello-world GET may show 3–6 %. Re-measure on a quiet machine with a proper tool (wrk/oha) in
  Phase 1 exit and Phase 5 (`design/BENCHMARKS.md`), and treat >5 % as a bug to investigate.

## ADR-007: Schema flags `pii` / `encrypt` as plain TypeBox options (Spike 6, DESIGN §26.6)
- Date: 2026-12-09
- Status: accepted (internal; no public API change)
- Context: DESIGN §10 lets schemas carry `pii: true` / `encrypt: true` so the logger, data export
  and the `encrypted()` column can find them. Spike: `spikes/keywords/` (Elysia 1.4.32, openapi 1.4.17).
- Findings (all tested):
  1. `t.String({ pii: true })` compiles: TypeBox options are open-ended, so no custom type
     registration or Ajv keyword setup is needed. The flags stay on the schema object.
  2. Validation ignores them: valid input passes, invalid input still returns 422; Static/Eden
     types are unchanged.
  3. They are present on the route's hook schema at runtime (`route.hooks.body`), so the logger and
     error reporter can walk the schema once at startup and build a redaction path list
     (spike helper `flaggedPaths`: objects, arrays as `[]`, optional, unions/`anyOf`).
  4. OpenAPI output keeps them as `"pii": true` / `"encrypt": true` (extension keywords). Decide in
     Phase 1 whether to rename to `x-pii` for strict OpenAPI tooling; behaviour is the same.
  5. They survive `Pick`, `Omit`, `Partial` and `Composite`, so schemas derived by `resource()` and
     `fromTable` keep their flags.
  6. Weakness: the option bag is `any`-typed, so `{ piii: true }` is not a compile error. Exposing
     flags through small helpers in `temenos/schemas` (e.g. `t.Pii(...)`) would catch typos, but
     that is public API and needs an ADR and approval in Phase 1; for now the flags are written
     as options.
- Decision: no custom keyword machinery. Implement redaction by walking route schemas at startup.
- Consequences: DESIGN unchanged. Phase 1 logger task uses a schema walker like the spike's.

## ADR-008: Zod through Standard Schema (Spike 7, DESIGN §10 / §26.7)
- Date: 2026-12-09
- Status: accepted (internal; no public API change). Zod stays an opt-in alternative to TypeBox.
- Context: DESIGN §10 offers `validation: 'zod'`. Spike: `spikes/zod/` (Elysia 1.4.32,
  `@elysiajs/openapi` 1.4.17, zod 4.6.7).
- Findings (tested):
  1. Validation via Standard Schema works for body, query and params, including `z.coerce`
     (query/params strings become numbers) and `.default()`; TypeBox and Zod can be mixed in one
     app and even in one route (TypeBox body, Zod response). Zod object responses strip extra
     fields like TypeBox ones do.
  2. Validation errors keep Elysia's `ValidationError` but with Zod issues (`path` is an array,
     TypeBox's is `/a/b`). A small normalizer maps both to the same
     `fields: [{ path: 'a.b', message }]` (spike `errors.test.ts`), so `VALIDATION_FAILED` is
     identical for both libraries. Message texts differ.
  3. OpenAPI needs `mapJsonSchema: { zod: … }`; the stock `z.toJSONSchema` is not enough:
     `z.date()` is unrepresentable, logs a warning and **drops the whole `responses` object**.
     A Temenos mapper (`spikes/zod/zod.ts`: `io: 'input'`, `unrepresentable: 'any'`, `date` →
     `{ type: 'string', format: 'date-time' }`) fixes this and makes defaulted fields optional.
     The plugin gives the mapper no input/output hint, so responses are documented with the
     `input` view (defaulted fields shown optional). Accepted cosmetic imprecision.
  4. `.meta()` survives into OpenAPI: `description`, `example`, `title`, and custom flags such as
     `pii: true` (also readable by the redaction walker, see ADR-007, but Zod schemas need their own
     walker; Zod's `_zod.def` tree, not JSON Schema, or the JSON Schema produced above).
     `id` metadata becomes `$defs` repeated per content type, noisy but valid.
  5. Eden types Zod bodies from the **output** type: a field with `.default()` is required in the
     client's types although the server fills it in (tested with `@ts-expect-error`). Prefer
     optional fields over defaults on request schemas, or accept it. Response and param types are
     exact (`z.date()` → `Date`, enums stay unions, no `any`).
- Decision: support Zod via Standard Schema as in the spike; ship the OpenAPI mapper and the
  validation-error normalizer in `src/elysia/`; document the Eden default-field limitation and
  the Zod-flag walker as part of the Zod option. TypeBox remains the default.
- Consequences: DESIGN unchanged apart from replacing its "[VERIFY …]" note with this result.

## ADR-009: Jobs, listeners and cron register with `.use()` (Spike 8, DESIGN §7 / §13 / §26.8)
- Date: 2026-12-09
- Status: accepted (by owner, 2026-12-09): removes the `jobs` / `listeners` module options from DESIGN §7.
- Context: DESIGN §7 allowed both `routes('/loans', { jobs, listeners })` and
  `.use(loanJobs)` in the service file and left the choice open. `job()`, `on()` and `cron()` must
  not register anything at import time, and two apps in one process must not share state
  (conventions). Spike: `spikes/registration/` (Elysia 1.4.32).
- Options considered:
  A. Module options `jobs: [...]`, `listeners: [...]`: a second way to do what `.use()` does;
     registration then hides inside `routes()`.
  B. A grouping helper (`background(...)`) returned from the service file: new public API for no gain.
  C. `job()`, `on()`, `cron()` return Elysia plugins; register them with `.use()` anywhere
     (service file, module, root app, a plugin). Same single mechanism as everything else
     (ADR-000: "one way to add anything: `.use()`").
- Findings for C (all tested):
  1. A plugin's `onStart` runs once and receives the **root** app even when the plugin is `.use`d
     inside a nested module, so definitions register into a per-app registry (`WeakMap` keyed by the
     app) regardless of where they are mounted. Two apps in one process stay isolated.
  2. The same job used from two modules registers once. A job that was never `.use`d fails with a
     clear error when queued (`Job "x" is not registered. Add it with .use(x)`).
  3. **Elysia dedupes plugins by `name`**, so two different jobs with the same name would silently
     drop the second. Each definition gets a unique plugin name and the registry throws at startup
     (`Job "x" is registered twice with different handlers`).
  4. Types: `Job<Payload>` carries the payload type (wrong payloads are compile errors); listener
     payloads are inferred from the event schema; `.use(job)` does not change the module's Eden
     types (type tests).
- Decision: option C. `jobs` and `listeners` are removed from the module options; the
  docs and the AI kit say "`.use()` your jobs/listeners/cron in the module's service file or in
  `app.ts`". `tmn gen job` adds the file and the `.use()` line.
- Consequences: DESIGN §7 module-options paragraph and §13 lose the open question;
  Phase 4 implements the registry as in the spike. If rejected, option A can be added later on top
  of C (`routes()` calling `.use` internally) without redoing the registry.

## ADR-010: Request id handling (Phase 1, request context)
- Date: 2026-12-09
- Status: accepted (internal behaviour; no new public export)
- Context: DESIGN §8/§9 put `requestId` in the context and in error bodies but did not say where
  it comes from. ADR-006 found `crypto.randomUUID()` to be the one measurable per-request cost.
- Decision: reuse an incoming `x-request-id` header when it matches `^[A-Za-z0-9._:-]{1,128}$`
  (safe to log and echo), otherwise generate a short id (random process prefix + base-36 counter).
  Always send the id back in the `x-request-id` response header, including on error responses.
  The hook is `onRequest` + `enterWith` as in ADR-006.
- Consequences: clients and proxies can correlate logs by sending their own id; unsafe values are
  silently replaced, never echoed. Ids are unique within a process and practically unique across
  processes; they are not secrets and not sequential across restarts.

## ADR-011: `defineEnv` behaviour and the `t` export (Phase 1)
- Date: 2026-12-09
- Status: accepted (small additions to DESIGN §6; the owner can veto)
- Decisions:
  1. The export is `defineEnv`. DESIGN §3 lists "`env` (`defineEnv`)"; `env` is the constant the
     app creates (`export const env = defineEnv(...)`), so there is no separate `env` export.
  2. Second parameter `{ source }` (default `process.env`). With the real environment a problem
     prints the full list and exits with code 1 (DESIGN §6). With an explicit `source` it throws a
     `TemenosConfigError`, so tests and tools can check errors without killing the process.
  3. An empty variable (`PORT=`) counts as not set; a schema `default` is applied by Temenos
     (TypeBox does not apply defaults when validating); `t.Optional` gives `undefined`.
  4. `secret: true` (a plain schema option, as in ADR-007): never printed in errors, and the
     property is non-enumerable on the frozen env object (hidden from `Object.keys`, spread,
     `JSON.stringify`, `console.log`) but readable directly. Names of declared variables and their
     `secret` flag are kept in a `WeakMap` (`getEnvMeta`, internal) for log redaction and
     `tmn doctor`.
  5. `t` is `Object.create(elysia.t)` plus `CommaList`, so Elysia's own `t` is not mutated and
     two apps never share changes. `CommaList` trims, drops empty items and validates and decodes
     every item with its own schema. Validation uses `TypeCompiler` from `elysia/type-system`,
     which already registers the `uri`, `email`, `uuid` and date formats.
- Consequences: the "Plugins declare their own env" rule in DESIGN §6 reuses `defineEnv`'s
  validation when plugins land. The production CORS check stays in Phase 3.
  6. New peer dependency `@sinclair/typebox` (`>=0.34 <1`, the range Elysia itself uses): the emitted
     `.d.ts` of `t.CommaList` names TypeBox types, and under strict package managers (pnpm) they must
     resolve from Temenos's own package. Not imported at runtime.

## ADR-012: Common schemas and `temenos/schemas` (Phase 1)
- Date: 2026-12-09
- Status: accepted. The Phone dependency was approved by the owner (2026-12-09); the rest are
  small API choices the design left open (the owner can veto).
- Decisions:
  1. **Phone** uses `libphonenumber-js/min` (v1.13.18, ~83 KB metadata) as a runtime dependency of
     `temenos`: per-country rules cannot be hand-rolled safely. `Phone({ country })` validates for
     that country and normalizes to E.164; without `country` only international numbers pass.
     Rejected: an India-only built-in (silently under-validates other countries).
  2. **Validation through TypeBox formats, normalization through `Decode`.** Checks are registered
     string formats (`temenos-email`, `temenos-url`, `temenos-phone-<country>`), so a failure is a
     normal path-aware validation error (`/email`). Throwing from `Decode` loses the field name,
     and Elysia's `error:` option replaces the whole 422 body with plain text, so neither is used
     for leaf schemas. Consequence: the default message is TypeBox's ("Expected string to match
     'temenos-phone-IN' format"); the error-handler task maps the `temenos-*` format names to
     friendly messages. Formats register lazily on first use (no import-time side effects).
  3. Functions: `Email(options?)`, `Phone({ country?, ...options })`, `Url(options?)`,
     `Money(options?)` (options pass straight to the schema). Constants: `IdParam`, `Pagination`,
     `DateRange`. Helpers: `paginated(item)`, `transform(schema, fn)`, `refine(schema, rules)`.
  4. `Email` and `Phone` are `pii: true` by default (ADR-007 flag; override with `pii: false`).
     `Url` accepts only `http:`/`https:` so a stored link can never be `javascript:`.
  5. `Money` is a strict whole number (`multipleOf: 1`, no strings; Elysia's `t.Integer` would
     accept numeric strings), default `minimum: 0`. `rupees(x)` is decimal-safe
     (`rupees(1.005) === 101`). `formatMoney(minorUnits, { locale = 'en-IN', currency = 'INR' })`
     uses `Intl.NumberFormat` and the currency's own number of decimals.
  6. `Pagination` is `{ page >= 1 (default 1), limit 1..100 (default 20) }` as in DESIGN §10;
     `DateRange` is `{ from, to }` as `Date`s with `to >= from`.
  7. `refine` rules are `{ path, message, check }` (`check` returns `true` when valid). The plain
     schema runs first; all failing rules throw one `ValidationIssuesError` carrying every
     `{ path, message }` for the error handler to list in `fields`.
  8. The package gets a second entry point `temenos/schemas`; the build uses `--splitting` so shared
     modules (like `t`) are not duplicated between entries. A packed tarball was installed into a
     clean project to verify runtime and types for both entries.
- Not in this task: `fromTable`, `listQuery`, `StoredFile` (database and storage phases).

## ADR-013: Validation defaults and the `VALIDATION_FAILED` response (Phase 1)

- Status: accepted (internal; follows DESIGN §9/§10)
- Decisions:
  1. **Strip unknown fields and coerce `query`/`params` are Elysia's own behaviour**, verified
     (nested objects stripped; numbers, booleans and repeated params coerced). Guarded by
     regression tests; no code of ours.
  2. **Trimming** is an `onTransform` hook that looks up the route's schema and trims only values
     the schema declares as strings (body, query, params). It runs before coercion. Opt out per
     field with `trim: false`; `secret: true` also keeps whitespace. Zod schemas are not trimmed
     (their own `.trim()` applies).
  3. **Error format:** global `onError` turns Elysia `VALIDATION` errors and `ValidationIssuesError`
     (from `refine`) into `400`, `code: VALIDATION_FAILED`, `fields: [{ path, message }]`, plus
     the request id. Paths are dotted (`tags.0.id`); a missing body is `body` /
     "Request body is required". TypeBox messages map to friendly text in
     `validation/messages.ts`; Zod messages pass through. Response-validation failures are not
     converted (a server bug is not a `400`).
  4. **Known limits:** Elysia reports a failed constraint on a coerced number (`t.Numeric({ minimum })`
     or `t.Number` in `query`/`params`) as one pathless error; the field is recovered by matching
     the offending value against the request values, and only the first failure is reported.
     Eden's types still show Elysia's `422` validation shape while the runtime answers `400`.
  5. `zod` is a dev dependency of `temenos` for tests only.
- Not in this task: `PARSE` errors (invalid JSON), `details`, non-validation errors (Errors task).

## ADR-014: Errors (Phase 1)

- Status: accepted (internal; names and shapes follow DESIGN §3/§9)
- Decisions:
  1. **Exceptions** are explicit classes (typed, `instanceof`-safe) extending `HttpException(message, status, options?)`.
     Options: `cause` (logged only), `description`, `details`, `code`. Default message is the
     reason phrase; default code is the class name in UPPER_SNAKE (`IM_A_TEAPOT`; unknown status
     `HTTP_ERROR`). Status must be an integer 400-599, otherwise `TemenosConfigError`.
  2. **Body:** `{ statusCode, error, message, code, requestId, description?, details? }`. DESIGN's
     example shows `details: {}`; it is omitted unless given. `description` (undefined in DESIGN
     beyond the constructor example) is sent as `description` when set. `cause` is never sent.
  3. **`errors({...})`** entries are `[status, message, { constraint? }?]`; keys must be UPPER_SNAKE.
     Each becomes a factory returning the built-in exception for that status (or `HttpException`
     when there is none, e.g. 451) with `code` fixed. Factories also expose `code`, `status`,
     `constraint` for the database classifier and the `errors` route option (next task). The
     `code` option is rejected by types on declared errors.
  4. **Handler order:** `createApp()` installs validation first, then the error handler; both are
     global `onError` hooks and the first to return wins. Response-schema failures reach the error
     handler as server bugs (500).
  5. **Elysia mapping:** `NOT_FOUND` → 404; `PARSE`, `INVALID_COOKIE_SIGNATURE`,
     `INVALID_FILE_TYPE` → 400 `BAD_REQUEST`; a thrown `status(n, body)` (code is the number) →
     that status, string body as `message`, object body as `details`; a returned `status()` is not
     an error and is untouched.
  6. **Unknown errors:** generic 500 `INTERNAL_SERVER_ERROR`; `stack` added only when
     `NODE_ENV === 'development'`. Reported through `reportError` (one JSON line on stderr for
     now; the logger task swaps in the app logger and the `ErrorTracker` contract). Thrown 5xx
     `HttpException`s are reported too; 4xx are not.
  7. Public: `HttpException`, 21 exceptions, `HttpStatus` (const object, not a TS `enum`),
     `errors`, plus types `HttpExceptionOptions`, `ErrorEntry`, `ErrorFactory`.
- Not in this task: typed `code` unions for Eden and automatic error documentation (the `errors`
  macro, next task); DB error classification (Phase 2).

## ADR-015: `routes()` and the route options (Phase 1)

- Status: accepted (internal; names and options follow DESIGN §3/§7/§12). Refines ADR-002.
- Decisions:
  1. **Login by default** is one local `derive` per `routes()` module that looks up the route's
     `public` marker (`detail.security: []`, cached per method and path) and throws 401. It is
     `derive`, not `onBeforeHandle` as in ADR-002, so the check runs **before body validation**
     (verified: an anonymous POST with an invalid body gets 401, not 400). It stays local so it
     cannot leak into sibling modules. Only `routes()` modules require login; plain Elysia routes
     added directly to `createApp()` are not guarded.
  2. **User resolution:** `createApp()` installs a global `derive` that asks the app's auth
     provider (`src/auth/provider.ts`, internal stand-in until the `Auth` contract in the plugin
     task) for the session, stores the user in the request context (`currentUser()`), and exposes
     `user`. Modules declare `user: AuthUser` type-only (an empty `resolve` cast); `public` types
     it `undefined`. A public module (`routes(p, { public: true })`) types `user` as `undefined`.
     Handlers added directly on `createApp()` get no typed `user` (use `currentUser()`).
  3. **`role`** is a macro (`beforeHandle`) reading `role` (string) or `roles` (string array) from
     the user; 403 `FORBIDDEN`. Typed from the app's `AuthUser['role']` when declared, else any string.
  4. **`errors`** (module option and route option) accepts one `errors()` object or a list. At runtime
     it injects `{ [status]: object schema }` into `response` (documentation); the module option is
     applied with `guard`, which gives Eden the **exact** code literals per status (type test).
     The route-level macro gives the status but a widened `code: string` (a macro function loses
     its generic); use module `errors` for exact codes.
  5. **`timeout`** uses Elysia's `wrap()` (private API: "do not use"), the only hook around the
     whole request. A race answers 408 `REQUEST_TIMEOUT` after 30 s (default) or the route's
     value; handlers that finish synchronously skip the timer. The handler is **not cancelled**.
     A startup check fails loudly if `wrap` disappears; regression tests cover it. Re-measure the
     overhead in Phase 5.
  6. **`cache`** is a `mapResponse` macro: `Cache-Control: public|private, max-age=N` (`private`
     when a user is logged in), `Vary`, weak `ETag` over the final JSON, `304` on a matching
     `If-None-Match`. GET/HEAD with status 200 and plain object/array/string bodies only.
  7. **Durations** (`timeout`, `cache.maxAge`): a number is seconds, or a string `'500ms'|'10s'|'5m'|'2h'|'1d'`.
     Bad values throw `TemenosConfigError` when the route is defined.
  8. **`tag`** defaults to the first non-param prefix segment, capitalized, put in `detail.tags`.
  9. Public: `routes`, `RoutesOptions`. `setAuthProvider` is internal.
- Not in this task: `rateLimit`, `idempotent`, `csrf` (Phases 3 and 5), automatic 400/401/403/404/429/500
  documentation and the OpenAPI wiring (OpenAPI task), the real `Auth` contract (plugin task).

## ADR-016: Logger (Phase 1)

- Status: accepted (internal except `logger` and the `createApp({ logger })` option, both in DESIGN §3/§5)
- Decisions:
  1. **API:** `logger.debug|info|warn|error(message, fields?)` and `logger.child(bindings)`; one JSON
     line per call on stdout: `{ level, time (ISO), msg, requestId?, userId?, tenantId?, ...bindings, ...fields }`.
     Method names beyond "logger" are not in DESIGN; they are the smallest useful set.
  2. **Resolution:** the exported `logger` is a proxy. Each request is bound to its app's logger
     (WeakMap keyed by the request context), so two apps in one process keep their own level and
     rules; outside a request it falls back to `info` with default redaction. `child()` is lazy, so a
     child made at module load still follows the app that is running. The built-in logger is not a
     replaceable plugin contract in DESIGN §14 (the service-proxy task covers `mail`, `sms`, ...).
  3. **Level** default `info`; `silent` when `NODE_ENV=test` (so fixtures stay quiet; apps under test
     pass `logger: { level: 'info' }` to capture). `redact` is a list of names or dotted paths.
  4. **Redaction** (copy, never mutate; cycle-, bigint-, Date- and Error-safe, depth 8):
     (a) keys flagged `pii`/`secret` in TypeBox route schemas (body, query, params, headers,
     response, nested, unions), collected lazily and recomputed when routes are added (ADR-007's
     walker); matched by key name at any depth, case-insensitive. (b) always: password, passwd,
     secret, token, accessToken, refreshToken, authorization, cookie, set-cookie, apiKey.
     (c) values of `secret: true` env variables (registered by `defineEnv`, process-wide, length >= 6)
     scrubbed from every string. (d) configured `redact`. Zod `pii` is not walked (ADR-008).
  5. **Request line:** `onAfterResponse` writes `{ msg: 'request', method, path, route, status,
     durationMs }`; no query string; 5xx at `error`, else `info`. A request cut short by
     the timeout is logged once as 408 (`warn`); the handler's late completion is not logged again. Unexpected errors log
     `request failed` with the full error through the same logger (`reportError`).
  6. `LoggerOptions` is exported as a type next to `CreateAppOptions`.
- Not in this task: `ErrorTracker` contract (plugin task), log shipping/pretty-printing (dev), runtime
  level change (DESIGN §17 "later"), health route quieting.

## ADR-017: OpenAPI and the API reference (Phase 1)

- Status: accepted (internal; options follow DESIGN §5/§18). `docs.enabled` default decided by the owner.
- Decisions:
  1. **`docs.enabled` defaults to on, off when `NODE_ENV === 'production'`** (owner decision,
     2026-12-09); `docs: { enabled: true }` publishes it in production. Read once at `createApp()`.
  2. **Wraps `@elysiajs/openapi`**, now a runtime `dependency` of `temenos` (was dev): the plugin is
     Elysia's official one and already walks routes and TypeBox/Standard Schema. Scalar UI at
     `docs.path` (default `/docs`), document at `<path>/json`, OpenAPI 3.1. The plugin is installed
     on the app but typed away (`as unknown as App`) so Eden's app type has no `/docs` routes.
  3. **Security:** scheme `bearerAuth` (`http`/`bearer`) in `components.securitySchemes`; `routes()`
     puts `security: [{ bearerAuth: [] }]` on every route in its guard `detail`, and `public` sets
     `security: []` (the same marker login-by-default reads, ADR-015). Plain Elysia routes added
     directly to the app are not marked secured. The Auth plugin may replace the scheme later.
  4. **Automatic error responses (DESIGN §9 table)** are added through the plugin's `references`
     option: 400 (`VALIDATION_FAILED` + `fields`) when a body/query/params schema exists, 401 for
     secured routes, 403 plus `x-roles` (set by the `role` macro) for role routes, 404 when the path
     has a `:param`, 500 on every route; statuses already declared (module/route `errors`) win.
     429 comes with `rateLimit` (Phase 3).
  5. **Gotcha:** the plugin writes the extra statuses into each route's `response` map **in place**,
     and routes of one module can share one map (module `errors`), so one route's 400/401 leaked
     into its siblings. `references()` therefore copies each route's `response` map first
     (regression test: asked twice, siblings stay clean). As a side effect those statuses are part
     of the runtime hook but only validate when a handler returns that exact status.
  6. **Zod:** `mapJsonSchema.zod` ports ADR-008's mapper (dates as ISO strings, never throws); Zod is
     loaded lazily with `createRequire` and declared an **optional peer dependency** (`^4`).
  7. **Known limits:** (a) the schema formats `temenos-email`, `temenos-url`, `temenos-phone-*` appear
     as-is in the document (unknown formats are treated as plain strings by generators); (b) `pii: true`
     stays as `pii` (not renamed `x-pii`; ADR-007 follow-up decided: keep); (c) no named component
     schemas yet: inline schemas, because Elysia only hoists `app.model()` definitions; named schemas
     arrive with `resource()`/`fromTable` (Phase 2); (d) `info.description` is empty (the plugin's default
     "Development documentation" is overridden).
- Not in this task: `tmn openapi` (CLI, Phase 6), 429 documentation, plugin-contributed security schemes.

## ADR-018: Plugin API and contracts (Phase 1)

- Status: accepted. Owner decisions (2026-12-09): providers register with `ctx.provide`; later fields
  are accepted and stored; only the `prefix` option for route control. Public names follow DESIGN §3/§19.
- Decisions:
  1. **`definePlugin(definition)`** returns a factory `(options?) => plugin`; the plugin is an Elysia
     plugin (routes keep exact Eden types, type test) plus `pluginMeta` (name, temenos range,
     provides, env variables, tables, events, commands) for `tmn add`. Fields as in DESIGN §19; only
     `name` is required. The name must be lower-case kebab.
  2. **Checks at the factory call (app startup):** `temenos` range via `Bun.semver.satisfies` against
     the installed version (read from package.json; a prerelease is checked as its release);
     options (defaults via TypeBox `Value.Default`, validation, unknown keys rejected with the known
     list); env via `defineEnv` (all problems at once, `secret`). Errors are `TemenosConfigError`s
     with the fix. Options are typed `Partial<Static<schema>>` at the call (TypeBox does not track
     defaults in types); `ctx.options` is the full resolved type.
  3. **Contracts:** `Contract<Name, Implementation>` objects `Mail`, `Sms`, `Storage`, `Cache`,
     `Queue`, `ErrorTracker`, `Database`, `Auth`, version 1, with minimal method shapes from DESIGN
     §14/§11/§12. These shapes are **provisional**: each service task (Phase 3/4) may add optional
     methods. `Auth` has `getSession` required and `roles`, `mount`, `cookieBased` optional until
     Phase 3's contract suite.
  4. **Registry per app** (`WeakMap` keyed by the `createApp()` app, no shared state): providers
     (one per contract; two providers or an undeclared `provide` is an error), started plugins, plugin
     names (a name used twice is an error). Each request is bound to its app's registry through the
     request context (like the logger).
  5. **Lifecycle:** each plugin starts once per app on `listen` (Elysia `onStart`, root app) or on the
     first request (an `onRequest` hook), whichever comes first. Starts are **serialized** in
     `.use()` order (Elysia runs `onStart` hooks concurrently, so a queue enforces order): `setup`,
     the `provides` check, then `onStart`. `createApp()` owns `onStop` and runs plugin `onStop`s in
     reverse start order; a throwing hook is logged and the rest still run (`stopPlugins`, also the
     base of graceful shutdown). A setup failure fails requests with a generic 500 and logs the cause.
  6. **Wired now:** `Auth` provider replaces the internal stand-in (`setAuthProvider` is now a test
     helper over the registry); `ErrorTracker` receives unexpected errors with `status`, `requestId`,
     `userId` (a throwing tracker is logged, never breaks the response); `health()` results are kept
     (`checkHealth`) for `/ready`; `jobs` (Elysia plugins) are mounted with the plugin.
  7. **Stored only:** `tables`, `events`, `commands`; per-route disable/override is not designed yet.
  8. **Dependencies:** none added (`Bun.semver`, TypeBox `Value` from the existing peer).
  9. Public: `definePlugin`, the eight contract objects, types `PluginContext`, `PluginDefinition`,
     `PluginMeta`, `Contract`, `ImplementationOf` and the eight `*Provider` interfaces.
- Not in this task: service proxies (`mail`, `sms`, … resolved from the registry: next task), the
  `/ready` route, `testPlugin()` and contract test suites (`temenos/testing`), `tmn add`.

## ADR-019: Service proxies (Phase 1)

- Status: accepted (internal; the exports `mail`, `sms`, `storage`, `cache` are in DESIGN §3)
- Decisions:
  1. `mail`, `sms`, `storage`, `cache` are plain objects whose methods look up the provider of the
     matching contract **on every call** through the request-bound app registry (ADR-018), so providers
     can be swapped and two apps never share one. Method lists come from the contracts.
  2. All contract methods are async, so a missing provider **rejects** with a `TemenosConfigError`
     (no synchronous throw before `await`/`.catch`). The message names the call, the contract, a
     concrete plugin to install and the `.use()` order rule. Outside a request/job (no bound app) it
     says so; a provider lacking a method names the plugin. Errors raised by the provider pass through.
  3. **No built-in defaults yet:** DESIGN §14 lists memory `Cache` and local `Storage` as defaults;
     they ship with the cache/storage tasks (Phase 4), so `cache`/`storage` currently fail with the
     install hint.
  4. **Not exported here:** `queue` (its API takes `job()` objects, Phase 4) and `http` (Phase 5).
     `logger` is already exported (ADR-016).
  5. Calls outside a request (scripts, startup, plugin hooks) have no app to resolve against; the
     background runner and `temenos/testing` will bind one. Until then the error says to call from a
     handler/job or wrap in `runWithContext`.
- Not in this task: contract test suites, test fakes (`temenos/testing`), `mail.queue`/`sms.queue`.

## ADR-020: Graceful shutdown (Phase 1)

- Status: accepted (internal; no new public API, no new `createApp` option)
- Decisions:
  1. **Bun does the draining.** Verified: `server.stop()` refuses new connections at once and
     resolves when in-flight requests are done. No request counter (an aborted request could leave one
     stuck and stall every shutdown). `shutdown()` (internal, `src/elysia/shutdown.ts`): mark
     `registry.stopping` (for the future `/ready`), `server.stop()` raced against a limit, then
     `stopPlugins` (reverse start order, ADR-018), then the app's own `onStop` hooks via `app.stop()`.
     An app that never listened (tests) runs its `onStop` hooks directly. Idempotent.
  2. **Limit 30 s, fixed** (same as the default request timeout, so a request can not outlive it by
     design). Past it: `server.stop(true)` cuts the rest, the result is `clean: false` and the exit
     code 1. Plugin stops share the same budget. Not configurable: a `createApp` option would be a
     public API addition; revisit if needed.
  3. **Signals:** SIGTERM and SIGINT handlers are installed when the server starts (Elysia `onStart`,
     so never for `handle`-only apps) and removed on stop (no leaks across apps or tests). First
     signal: shutdown then `process.exit(0|1)`; second signal: exit 1 at once. `app.stop()` called
     by the user also removes them and runs `stopPlugins` (not awaited by Elysia).
  4. **Jobs:** background workers stop through their provider plugin's `onStop` (Phase 4), so the
     sequence needs no job-specific step.
  5. A real child process test (fixture app, SIGTERM during a slow request) asserts: the request
     finishes with 200, plugins stop in reverse, hooks run, exit code 0.
- Not in this task: the `/ready` route (Phase 5), rejecting requests that arrive on kept-alive
  connections during the drain (Bun closes idle connections; revisit with `/ready`).

## ADR-021: `temenos/time` signatures and timezone source (Phase 1)

- Status: accepted (owner chose the shape; DESIGN §3 listed only the names)
- Decisions:
  1. Plain functions, no hidden state beyond the request context: `localDay(date, opts?)` → `'YYYY-MM-DD'`,
     `localHour` → 0-23, `formatLocal(date, pattern='YYYY-MM-DD HH:mm', opts?)` (tokens `YYYY MM DD HH mm ss`),
     `addMinutes(date, n)`, `hoursUntil(date, from=now)` (fractional, negative when past),
     `hoursBefore(date, n)`, `isOnTheHour(date, opts?)` (local `HH:00:00.000`).
     Inputs: `Date | number | string`; invalid input throws `TemenosConfigError` naming the fix.
  2. Timezone order: `{ timezone }` option → timezone of the app bound to the current request/job
     (via `currentRegistry()` + `getAppConfig`) → `UTC`. Apps stay isolated.
  3. Implemented with `Intl.DateTimeFormat` (`hourCycle: 'h23'`, so midnight is 0), formatters cached
     per timezone. No date library dependency. Separate entry `temenos/time` (package export + build entry).
  4. `addMinutes`/`hoursBefore`/`hoursUntil` are pure instant arithmetic, so they ignore timezone and
     daylight saving by design.

## ADR-022: `temenos/testing` (Phase 1)

- Status: accepted (owner chose the DESIGN §20 sketch as the shape)
- Decisions:
  1. `testApp(app, { overrides?, user? })` and `testModule(routes, { user?, overrides? })` return
     `{ client, as(user), request(path, init?), mail, sms, storage, cache, queue, stop() }`.
     `client`/`as()` are Eden `treaty(app)` clients (in-process, fully typed). `as()` takes an id or
     `{ id, role... }`.
  2. Fakes and overrides are installed in a new `Registry.overrides` map that `getProvider` reads
     before plugin providers, so a fake wins over a real provider plugin (no real mail in tests) and
     no "provided by both" conflict arises. `Override` is typed per contract (`[Mail, impl]`).
  3. Login without a real auth plugin: a fake `Auth` override reads a header
     (`x-temenos-test-user`, JSON user). It exists only in testing apps; unknown to production code.
  4. Queue fake records jobs and runs a handler only on `t.queue.run(job)` (tests decide when work
     happens); the `queue` proxy itself arrives with Phase 4.
  5. `@elysiajs/eden` becomes an optional peer dependency (used only by `temenos/testing`).
     `stop()` runs the internal `shutdown()`.
  6. Deferred: `database: 'rollback'`, `t.users`, `t.events`, `t.time`, `t.webhooks`, `testPlugin`,
     `defineFactory`, contract test suites (come with their phases; `defineFactory`/`testPlugin` are
     already listed in DESIGN §3 and add to this entry).

## ADR-023: Phase 1 exit check (fixture app, role-before-validation, overhead numbers)

- Status: accepted for the code changes; the performance finding needs the owner's call.
- Evidence: `test/fixtures/library/` (members + loans modules, `sms-outbox` plugin with routes and an
  `Sms` provider), `test/phase1-exit.test.ts` (validation, 400 field list, coercion, login/roles,
  typed errors, safe 500, 408, 204, plugin routes + provider, OpenAPI paths/security/error
  responses, request log line, `testApp`), `test/types/phase1-exit.types.test.ts` (Eden: exact error
  codes, typed body, plugin routes in the client).
- Bug found and fixed: the `role` macro ran in `beforeHandle`, after body validation, so a user
  without the role got `400` with field details instead of `403`. It now runs as a macro `transform`
  (before validation). Regression test in `routes.test.ts`.
- Performance fixes: validation hook caches its per-route lookup (was a linear scan per request);
  request logging slices the path instead of `new URL`.
- Overhead (design/BENCHMARKS.md): about 23 µs per request on empty handlers (GET 75k to 27k rps, validated POST 39k to 20k
  rps on one core). The ADR-006 target (< 3 %) holds only for handlers slower than about 0.8 ms.
  **Corrected by ADR-029 (2026-12-10):** those numbers came from a load generator that was the
  bottleneck; the real cost is about 5 µs per request, and the target is now a µs budget.
- Known wart: OpenAPI paths of `routes('/x').get('/')` are `/x/` (trailing slash); routes match both.
- Still open for later phases: Eden types show Elysia's 422 shape while runtime returns 400
  (ADR-013), `temenos-email`-style formats raw in OpenAPI, no named component schemas until Phase 2.

## ADR-024: `database()` wrapper (Phase 2)

- Status: accepted. Deviation from the owner's package choice, matching DESIGN §3: `database` (and
  later `transaction`) are exports of `temenos`, not of `@temenos/drizzle`, because the wrapper is
  generic (duck-typed on `.transaction`) and DESIGN §3 lists them under `temenos`. `@temenos/drizzle`
  (the `drizzle(db)` plugin, columns) is created when its first task needs it.
- Decisions:
  1. `database(client)` returns a `Proxy` typed as `Client`: property reads go to the open
     transaction of that client when one exists, else to the client; functions are bound to
     their source. Wrapping twice is a no-op. Drizzle's `tx.transaction` makes the savepoint.
  2. The context's `tx` slot is a `Map<client, handle>` (per database, copy-on-write via
     `withContextOverride`), so two databases never share a transaction and concurrent requests are
     isolated (tests). Internal helpers `activeTransaction` / `withTransaction`; `transaction()` uses them.
  3. Verified with Drizzle 0.45.4 + Bun's `SQL` (`drizzle-orm/bun-sql`) against Postgres 17: rollback
     undoes writes, commit persists, inner failure rolls back to the savepoint only.
  4. Test database: `docker-compose.yml` Postgres is published on **15429** (5432 and 5433 are taken on
     the dev machine; it was 54329 until 2026-12-14). Test ports stay below 32768, outside Linux's ephemeral
     range: a port inside it can be held by an outgoing connection, which failed a CI run. `TEST_DATABASE_URL` overrides; DB tests skip with a warning when unreachable.
     On this machine `docker compose` needs a `DOCKER_CONFIG` without the missing `docker-credential-desktop` helper.
  5. `drizzle-orm` is a devDependency of `temenos` (tests) and of the docs package, not a dependency
     or peer: core never imports it.

## ADR-025: `transaction()` and `@temenos/drizzle` (Phase 2)

- Date: 2026-12-10
- Status: accepted. `transaction` is in DESIGN §3 and `.use(drizzle(db))` in DESIGN §5; the contract
  change uses ADR-018's "shapes are provisional". The owner can veto the small additions marked below.
- Decisions:
  1. **Which database:** `transaction(fn)` uses the `Database` provider of the app handling the current
     request or job (DESIGN §5 `app.use(drizzle(db))`, §11 contract). No process-wide default, so two
     apps in one process keep their own database (test). Outside a request/job, or in a context of no
     app, it throws a `TemenosConfigError` saying where to call it (as the service proxies do, ADR-019);
     no context is created on the fly.
  2. **Contract change:** `DatabaseProvider.transaction(fn: (tx) => Promise<T>, outer?)` opens a
     transaction on `client`, or a savepoint inside the open handle `outer`, and calls `fn` with the
     handle. It was `transaction(fn: () => Promise<T>)`, which left every provider to manage the request
     context. `client` is now `object` (it keys the open transactions). Core owns the context binding
     and the nesting, so all providers nest the same way.
  3. **Nesting = savepoints, taking turns.** Verified on Postgres 17 + Bun `SQL` (Drizzle's
     `tx.transaction` calls Bun's `savepoint`): three nested transactions started together with
     `Promise.allSettled`, the second failing, **silently lost the writes of the other two** (both
     reported success). Nested transactions under one open transaction therefore run one after another
     (a promise chain per handle, `WeakMap`). Plain queries run in parallel inside one transaction
     still share its connection; the docs and the AI kit say to `await` them one by one.
  4. **Bug fixed in core (found by this task):** `withContextOverride` copied the context, but the app
     registry and the app logger are bound to the context object (WeakMaps), so inside any transaction
     the service proxies, `temenos/time` and `logger` lost their app (the fallback logger was used).
     Derived contexts now inherit from the outer one (`Object.create`, only `tx` overridden), bindings
     are keyed by `rootContext(ctx)`, and `setUser`/`setTenant` write to the root, so a login inside a
     transaction is visible after it. Regression tests in `context.test.ts`.
  5. **`@temenos/drizzle`** (new package, `plugins/drizzle`, created as ADR-024 planned): `drizzle(db)`
     is a `definePlugin` plugin (`name: 'drizzle'`, `temenos: '^0'`, `provides: Database`) giving
     `client`, `transaction` (`(outer ?? db).transaction(fn)`) and `ping` (`select 1`). It accepts the
     `database()` wrapper or the raw client (`rawClient()` unwraps). Peer dependencies: `temenos ^0`,
     `elysia ^1.4`, `drizzle-orm ^0.45` (users configure Drizzle themselves). Addition to DESIGN: the
     exported type `DrizzleClient` (what the plugin needs from a client). No `health` yet: it comes
     with the `/ready` task.
  6. **Build gotcha:** the plugin's tsconfig maps `temenos` to core's source (so tests share one copy,
     like `docs/`), and `bun build` then **bundled core into the plugin** (13 KB, a second registry in a
     user's app). The build uses `--tsconfig-override tsconfig.build.json` (no paths; 466 bytes, imports
     `temenos`); `test/build.test.ts` guards it. Typecheck-only tsconfigs (`plugins/drizzle`, `docs`)
     set `declaration: false`, because through the workspace symlink TypeScript reports core's internal
     types as "not portable" (TS2883) although nothing is emitted.
- Not in this task: outbox delivery after the outermost commit (Phase 4; derived contexts already share
  the outbox array, and `transaction()` is the hook point), `testApp({ database: 'rollback' })`,
  isolation-level options (not in DESIGN; Drizzle's `db.transaction(fn, config)` remains available),
  the DB health check.
- Known limit: inside Drizzle's own `db.transaction(async (tx) => ...)`, `db` still follows the outer
  `transaction()`; only `tx` is in the savepoint. Documented: nest with `transaction()`.

## ADR-026: Database error classifier (Phase 2)

- Date: 2026-12-10
- Status: accepted (follows DESIGN §9/§11; the owner can veto the choices marked below)
- Context: DESIGN §9 maps unique → `409 DUPLICATE` (+ `field`), foreign key → `409 REFERENCE_ERROR`,
  not-null/check → `400 BAD_REQUEST`, and `errors({ X: [.., .., { constraint }] })` wins over that
  mapping. §11 puts an "error classifier" in the `Database` contract.
- Verified (Postgres 17, Bun `SQL`, Drizzle 0.45.4): Drizzle wraps the driver error in
  `DrizzleQueryError` with the `PostgresError` as `cause`. Bun puts the SQLSTATE in **`errno`**
  (`code` is `ERR_POSTGRES_SERVER_ERROR`); node-postgres/postgres.js use `code`. Unique and foreign-key
  errors give `constraint`, `table` and `detail: 'Key (email)=(ann@…) already exists.'` (the value is
  user data); not-null gives `column` and no constraint; a delete still referenced says
  `is still referenced` and reports the *referencing* table.
- Decisions:
  1. **Split:** the provider classifies, core maps. `DatabaseProvider.classify?(error) →
     DatabaseViolation | undefined` (`kind`, `constraint?`, `fields?`, `referenced?`; new exported type
     `DatabaseViolation`). The global error handler asks the current app's provider for errors that
     are not `HttpException`s or Elysia errors; a throwing classifier is ignored (the error stays a 500).
  2. **Postgres classifier in `@temenos/drizzle`:** SQLSTATE 23505/23503/23502/23514 from `errno` or
     `code`, searched through up to 4 levels of `cause`; columns parsed from `detail`'s `Key (...)`
     (quotes stripped, values dropped) or `column`; mapped to the property names of the schema given
     to `drizzle({ schema })` (`db._.fullSchema`, `getTableColumns`), else column names.
  3. **Bodies (wording not in DESIGN):** `field` when exactly one field; several → `details.fields`.
     Messages: "A record with this email already exists", "memberId refers to a record that does not
     exist", "This record is still used by other records" (no field: it would name the other table's
     key), "name is required", "A value is not allowed". Never the clashing values, constraint or table
     names. Violations are 4xx: not sent to the error tracker.
  4. **Finding the `constraint` entry without global state:** `errorResponses()` (which builds the
     module/route `errors` schemas) records the factories that have a `constraint` in a `WeakMap` keyed
     by the schema object. On a violation, the handler walks the app's routes (`hooks.response` and
     `hooks.standaloneValidator[].response`; route-level `errors` macros land in the latter), caches
     constraint → factory per app (rebuilt when routes are added), and throws that factory's exception
     with the database error as `cause`. Consequence: an `errors()` object only used in services and
     never listed in an `errors` option is not found (the docs and AI kit say to list it; listing it
     also documents and types the code). First declaration wins if two entries name one constraint.
  5. Mapping happens in the HTTP error handler. A service that wants to react to a violation itself
     still sees the raw driver error.
- Not in this task: automatic OpenAPI documentation of `409 DUPLICATE`/`REFERENCE_ERROR` (not in the
  DESIGN §9 table), exclusion constraints (23P01) and other drivers/databases.

## ADR-027: Column helpers, `updateVersioned()` and `provider()` (Phase 2)

- Date: 2026-12-10
- Status: accepted. One **public API addition to core** (`provider`), approved by the owner before
  implementation; DESIGN §3 and §11 updated. The other choices are marked below and can be vetoed.
- Context: DESIGN §11 lists the column helpers of `@temenos/drizzle/columns` (`timestamps`,
  `softDelete`, `version`, `money`, `encrypted`, `audited`) and `updateVersioned(table, row, changes)`
  → `409 STALE_VERSION`. The helper shapes are not specified anywhere.
- Verified (Drizzle 0.45.4, Bun 1.4.5, Postgres 17): `customType`'s `toDriver`/`fromDriver` are
  **synchronous**, so `crypto.subtle` (async) cannot be used; `node:crypto`'s `createCipheriv`
  (`aes-256-gcm`) is sync under Bun and throws on a changed ciphertext. `$defaultFn` / `$onUpdateFn`
  exist and accept `SQL`, so `sql\`null\`` is how a dynamic default writes NULL. `references()` takes
  `() => PgColumn`.
- Decisions:
  1. **New subpath `@temenos/drizzle/columns`**, a second build entry point. `test/build.test.ts`
     now checks every entry point imports `temenos` instead of bundling it (ADR-025's gotcha).
  2. **`provider(contract)` added to core** (`temenos`), the only way a plugin could reach
     `updateVersioned`'s database: `PluginContext` had `provide` but no read path, and
     `currentRegistry` / `getProvider` are internal. It resolves against the app of the current
     request or job (two apps in one process keep their own, tested) and throws a
     `TemenosConfigError` naming the contract, like the service proxies (ADR-019). Only the throwing
     form ships; an optional lookup waits until Phase 4 actually needs one ("contracts stay minimal").
  3. **`timestamps()`** → `createdAt` / `updatedAt`, `timestamptz`, `mode: 'date'`, `defaultNow()`,
     `updatedAt.$onUpdate(() => new Date())`. **`money(name)`** → `bigint({ mode: 'number' })` holding
     minor units, matching `Money` / `rupees()` (`integer` would cap at about ₹21 million).
  4. **`softDelete()`** → a nullable `deletedAt`. Drizzle has no global query filter, so "auto-filter"
     can only mean *where the framework builds the query*: `resource()` and `paginate()` (their own
     tasks) filter, hand-written queries do not. `notDeleted(table)` (addition, DESIGN §11 updated) is
     the explicit filter; `softDeleteColumn(table)` is how the framework detects the column — by the
     `deletedAt` property, since core cannot import the plugin.
  5. **`version()`** → `integer` not null default 1. **`updateVersioned`** updates
     `where id = ? and version = ?`, setting `version + 1`; no row matched → `ConflictException` with
     code `STALE_VERSION`. A row **deleted** meanwhile gives the same 409, not a 404 (one extra query
     to tell them apart was not worth it; documented). It uses `provider(Database).client`, so it
     joins an open `transaction()` when the user passed the `database()` wrapper to `drizzle(db)`.
  6. **`encrypted(name, options?)`** → `text` holding `v1:<iv>:<tag>:<ciphertext>`, each base64,
     AES-256-GCM with a fresh 12-byte IV per write (the same value encrypts differently every time,
     tested). A changed ciphertext throws. The `v1` prefix is the seam for Phase 3's key rotation.
     **Provisional (Phase 3 finishes it):** the key is `options.key()` or `ENCRYPTION_KEY` from the
     environment, 32 bytes as base64 or hex; a wrong length is a configuration error naming
     `openssl rand -base64 32`. Encrypted columns cannot be searched, sorted or indexed in SQL.
  7. **`audited(users)`** (shape not in DESIGN, vetoable): `createdBy` / `updatedBy` text columns
     referencing `users.id`, filled from `currentUser()` via `$defaultFn` / `$onUpdateFn`, `null` in
     jobs, seeds and scripts. The argument is the **user** table, which is what makes the foreign key
     possible; its `id` must be text, like `AuthUser['id']`.
- Not in this task: the `resource()` / `paginate()` side of the soft-delete filter and of
  `STALE_VERSION` (their own tasks), key rotation and the `crypto` service (Phase 3), `audited()`
  writing a full history table (not in DESIGN; `audited` records who, `timestamps` records when).

## ADR-028: `listQuery()`, `fromTable()` and `paginate()` (Phase 2)

- Date: 2026-12-10
- Status: accepted. Moves two names out of core, **approved by the owner before implementation**;
  DESIGN §3, §10 and §11 updated. Additions marked below can be vetoed.
- Versions checked: `drizzle-typebox` **0.3.3** is still the latest stable release (not deprecated;
  peers `drizzle-orm >=0.36.0`, `@sinclair/typebox >=0.34.8`, both satisfied by what is installed).
  A `1.0.0-beta` line exists under the `beta` tag as part of the Drizzle v1 beta; not used.
- Verified (Elysia 1.4.32, drizzle-typebox 0.3.3):
  1. Elysia does **not** parse `?filter[year]=1925` into an object: the query carries the flat key
     `'filter[year]'`, which validation then strips as unknown. Temenos has to fold it.
  2. `createSchemaFactory({ typeboxInstance: t })` with **Elysia's** `t` is required: the default
     instance emits `{ type: 'Date' }` for a timestamp, which Elysia does not accept, while the
     factory emits Elysia's `t.Date()` union (Date, ISO string, date, number).
  3. drizzle-typebox maps every `customType` column to `t.Any()` (`dataType === 'custom'`), so
     `encrypted()` columns would be unvalidated.
  4. `t.Optional(t.Integer({ default: 1 }))` keeps the default at run time **and** frees clients from
     sending the field; without `t.Optional` an Eden client must pass `page` and `limit`.
- Decisions:
  1. **Placement:** `listQuery` is pure TypeBox and stays in `temenos/schemas`. `fromTable` and
     `paginate` move to **`@temenos/drizzle`** (DESIGN §3 said core). `fromTable` is specified as
     "via drizzle-typebox", whose peer is `drizzle-orm`, and `paginate` builds Drizzle queries;
     keeping them in core would reverse ADR-024's "core never imports Drizzle" and block a future
     Kysely or Prisma provider from supplying its own. The plugin now also peers on
     `@sinclair/typebox` and depends on `drizzle-typebox`.
  2. **`?filter[x]=` is folded in `src/elysia/validation.ts`**, in the `onTransform` that already
     caches per-route schemas: keys matching `field[property]` are folded into `field` when the query
     schema declares `field` as an object. Keys for anything else are left alone, so they are
     stripped as the unknown fields they are. An Eden client sending `{ filter: { year: 1925 } }`
     serializes to the same thing and works end to end (test).
  3. **A filter, sort field or search column that is not allowlisted is ignored, not rejected**
     (`?filter[title]=` on a route that allows only `year` returns unfiltered results, and `sort`
     outside the list is a 400 because it is a union of literals). Ignoring matches DESIGN §10's
     "strip unknown input fields"; it is deliberate, and documented so nobody reads a full list as a
     filtered one.
  4. **`listQuery` adds only what you ask for**: with no options it is just `page` and `limit`.
     `filter` types come from the item schema, so `?filter[year]=abc` is a `400 VALIDATION_FAILED`;
     booleans become `t.BooleanString()` because Elysia coerces numbers inside a nested object but
     not booleans. `sort` is a union of `field` and `-field` literals, so the API reference lists the
     allowed values. **Addition (not named in DESIGN):** the search parameter is `?search=`, and
     `range` names one date column, adding `?from=` and `?to=`.
  5. **`fromTable(table, { mode, omit, overrides })`.** **Addition: `mode`** (`'select'` default,
     `'insert'`, `'update'`), without which a create input cannot be built. Custom columns stored as
     text (`encrypted()`) are described as `t.String()` instead of `t.Any()`; other custom columns
     still need an `overrides` entry, and that is documented. Columns are **not** auto-omitted in
     insert mode: `omit` stays explicit, as DESIGN has it.
  6. **`paginate(table, query, options)`** takes the same `filter` / `sort` / `search` / `range`
     lists given to `listQuery` (the documented pattern is one `as const` object shared by both), so
     a client can never reach a column the route did not allow. It hides `softDelete()` rows through
     `notDeleted(table)` — this is the auto-filter ADR-027 deferred — counts with one `count(*)`
     query, and returns the `paginated()` body. Search is `ilike '%term%'` across the listed columns.
- Not in this task: `resource()` (its own task) wiring these together, cursor pagination (DESIGN §25),
  full-text search ranking, and `fromTable` on views or enums (drizzle-typebox supports both).

## ADR-029: Route-level compilation instead of global hooks (Phase 5)

- Date: 2026-12-10
- Status: **accepted (by the owner): option D.** Route-level compilation is **not** adopted; the
  corrected measurements stand, DESIGN §26.5 is restated as a microsecond budget, and option C
  (optimizing the three hot hook bodies) stays available for Phase 5 if a profile justifies it.
- Context: `createApp()` installs eight global hooks on every app: `onRequest` (request context),
  `wrap` (timeout), `mapResponse` (response defaults), `onTransform` + `onError` (validation),
  an **async** `derive` (user resolution), `onError` (error handler) and `onRequest` +
  `onAfterResponse` (request logging). They run for every request whether or not a route uses the
  feature. The proposal: inspect each route at startup and attach only the hooks that route needs,
  as route-level hooks/macros, so Elysia's AOT compiles them into the route's own handler; features
  that are off add nothing. Target < 5–10 µs over plain Elysia, no separate compiler.
- **The 23 µs this proposal was aimed at does not exist.** Re-measured with `wrk` 4.2.0 before
  deciding (`bench/wrk.sh`, `bench/layer-server.ts`, server on core 0, `wrk -t4 -c64` on cores 2-7;
  full numbers in `design/BENCHMARKS.md`). The Phase 1 figure came from `bench/load.ts`, a Bun load
  generator that was **itself the bottleneck**: it capped plain Elysia at 72–78k rps where `wrk`
  sustains 215k from the same server, so "plain" measured the generator while Temenos measured the
  server, and the difference folded the generator's cost into Temenos's.

  | | Phase 1 (`bench/load.ts`) | Re-measured (`wrk`) |
  |---|---|---|
  | plain Elysia, GET | 72–78k rps | **215k rps** |
  | full Temenos, GET | 24–28k rps | **102–107k rps** |
  | cost per request | ~23 µs | **4.7–5.1 µs** |
  | POST (validated) | ~23 µs | **5.4 µs** |

  **The target is already met**: 4.7–5.4 µs is at or below the bottom of the proposed 5–10 µs band,
  with no change to the architecture.
- Where the remaining ~5 µs is (GET, µs added by each layer over a socket):

  | Layer | Added | Can a route skip it? |
  |---|---|---|
  | Validation defaults | **1.75** | Only when the route has no string schema |
  | Request logging | **1.27** | No — app-wide policy |
  | Request context | **1.18** | No — `currentUser()`, `transaction()`, `logger`, `requestId` |
  | Timeout `wrap` | 0.25 | Yes, when no timeout is set |
  | User resolution (async `derive`) | 0.11 | Yes, on `public` routes / no `Auth` provider |
  | Response defaults `mapResponse` | 0.07 | Rarely — needs a static answer about `Date`s |
  | Error handler | 0.03 | No |
  | `routes()` + `createApp()` extras | 0.47 | — |

  The four features an app may genuinely not use cost **0.46 µs combined**. Everything expensive is
  on for essentially every app. This matches the micro-measurements in `spikes/routecomp/`: under
  Elysia's AOT an empty hook costs nothing measurable, and a *global* hook costs no more than a
  *route-level* one (the only structural cost is a hook being `async`, +0.10 µs).
- Options considered:
  - **A. Route-level compilation as proposed** — `createApp()` inspects `app.routes` at startup and
    attaches per-route hooks. Ceiling is **0.46 µs** (9 % of the overhead), and it would be spent on
    the one thing measurement says is nearly free. Elysia also compiles a route when it is
    **defined**, and `createApp()` runs *before* `.use(routes)`, so it means mutating
    already-registered routes after compilation — unsupported, and fragile across Elysia upgrades.
  - **B. Attach at definition time in `routes()`** — same idea where it is supported: `routes()`
    already installs the macro set and knows each route's options. Same 0.46 µs ceiling, but no
    internals. Routes added with a bare `.get()` on `createApp()` (legal per DESIGN §2.3) still need
    the global fallback, so two paths to maintain.
  - **C. Optimize the three hot bodies, keep them global** — the only option aimed at the 4.2 µs
    that actually dominates: skip the validation hook for routes without string schemas (−1.75 on
    those routes), merge the two logging hooks into one and build the JSON line more cheaply
    (−1.27 share), and revisit what the context stores per request (−1.18 share). No public API
    change, no Elysia internals.
  - **D. Do nothing** — 4.7 µs is already inside the proposed target and is roughly 0.5 % of a
    1 ms handler. Record the corrected numbers and move on.
- **Decision: D.** A and B are rejected: they target 0.46 µs of a 5 µs budget, and A relies on
  Elysia internals to do it. C stays on the table for Phase 5, to be opened only by a profile.
  The honest outcome of this ADR is that the problem it was written to solve was a measurement
  artifact, now corrected in `design/BENCHMARKS.md`.
- Consequences (D, done in this change):
  - **DESIGN §26.5** now reads **"< 10 µs per request over plain Elysia on an empty handler"**,
    measured with `bench/wrk.sh`, instead of "< 3 % throughput loss". A percentage is the wrong
    shape for a fixed cost: the same 5 µs is 50 % of a 10 µs handler and 0.5 % of a 1 ms one. The
    build meets the budget with about 2× headroom (4.7 µs GET, 5.4 µs validated POST).
  - `quality-gates.md` carries the same budget, says to measure with an external load generator,
    and flags a regression of more than 1 µs instead of a percentage.
  - `design/BENCHMARKS.md` is corrected, and `bench/wrk.sh` is the script any quoted figure comes
    from. No code, public API or user-visible behavior changes.
  - If **A** or **B** were accepted anyway: **DESIGN §5** ("`createApp()` returns an Elysia instance
    pre-loaded with …") becomes "attaches to each route only what it uses, with the global set as a
    fallback"; **DESIGN §7** gains the responsibility for option B; **DESIGN §2.8** is worth
    re-reading, since A leans on Elysia internals far harder than anything Temenos does today.
    No public API or user-visible behavior changes either way, so no changeset.
  - **§17** unchanged in every option: request logging stays app-wide policy.
- Not in this ADR: a separate compiler or codegen step (out of scope by the request), and changing
  what the request context stores (that is option C's third item, and needs its own profile).

## ADR-030: Where the per-request cost actually is (profiling spike, Phase 5)

- Date: 2026-12-10
- Status: **accepted (by the owner).** Fix 2 implemented (see "What fix 2 turned out to be" at the
  end); fixes 1, 3, 4 and 5 are not taken.
- Spike: `spikes/profile/` (`variant.ts` one variant per process, `run.sh`, `alloc.ts`), Bun 1.4.5,
  Elysia 1.4.32, `taskset -c 0`, best of 5 × 50k requests, CPU profiles with
  `bun --cpu-prof --cpu-prof-md`.
- **Route-level compilation stays rejected** — ADR-029, accepted as option D, already records this:
  global hooks cost the same as route-level ones under Elysia's AOT, and the features a route could
  skip are worth 0.46 µs of a ~5 µs budget.
- **Three premises of the request were stale** (all from the superseded Phase 1 benchmark):
  there is no ~12 µs in-process/socket gap, logging is not 6.3 µs and validation is not 2.6 µs.
  Measured today: in-process full stack **3.79 µs** over plain (`bench/layers.ts`), socket with wrk
  **4.69 µs** (`bench/wrk.sh`). The gap is **~0.9 µs**, not 12 — the socket path does real HTTP
  parsing and syscalls, which amplifies the same fixed work slightly. The old 11 µs came from a
  loaded machine and the old 23 µs from a saturated Bun load generator (ADR-029).

### Top 5 costs, with evidence

Each measured in its own process against the same plain-Elysia baseline (≈0.51 µs/request).

| # | Cost | Measured | Evidence |
|---|---|---|---|
| 1 | **An empty `onAfterResponse` hook** | **+0.62 µs** | `ctl:onAfterResponse` is an empty global hook and costs +0.617; `ctl:onRequest` costs +0.007. Registering the hook, not its body, is the cost. |
| 2 | **`validationDefaults` makes Elysia parse cookies** | **+0.69 µs of its +0.95** | The CPU profile of `real:validation` has `parseCookie` at 16.9 % and `createCookieJar` at 4.8 %, called from Elysia's compiled `handle`; the `plain` profile has **no cookie functions at all**. `infer:touch-cookie` (a hook that only reads `ctx.cookie`) costs +0.691 on its own. |
| 3 | **Log fields built before the level is checked** | **+0.39 µs, ~660 B/request** | `log:eager` (+1.23) vs `log:guarded` (+0.37) in one run, +0.65 vs +0.37 in another. `alloc.ts`: logging allocates **659–686 B/request** where plain, context and validation allocate **1–2 B**. All of it is discarded: the benchmark runs at `level: 'silent'`, so `emit()` returns before writing. |
| 4 | **Request context** | **+0.61 µs** | `ctx:enterWith` +0.26, `ctx:enterWith+header` +0.61, `real:context` +0.55. Roughly half is `AsyncLocalStorage.enterWith`, half the `x-request-id` header write. |
| 5 | **A second `WeakMap` keyed by `Request`, plus a closure per request** | **+0.18 and +0.08 µs** | `log:weakmap` +0.10/+0.18, `log:closure` +0.26/+0.29. The closure is registered for the timeout logger on every request, whether or not a timeout is set. |

### A leak that is not one

`heapUsed` after one `Bun.gc(true)` suggested 38–186 MB retained, scaling linearly with request
count. With five GC passes and settling it goes to **−0.5 to −1 MB**: no retention. Temenos's
per-request maps (`bound`, `roots`, `states`, `starts`) are all `WeakMap`s, and WeakMap entries need
more than one cycle to go. **Recorded so nobody re-finds it as a leak.** The real finding is churn,
not retention: ~660 B/request from logging, ~1.1–1.45 KB/request for the full stack.

### A fix for each

1. **Do not register the response hook when nothing could be written.** The logger knows its level at
   `createApp()` time; at `level: 'silent'` the `onAfterResponse` need not exist. Removes +0.62 µs
   when logging is off, nothing when it is on.
2. **Keep the validation hook's context access narrow.** Elysia's AOT decides what to build per
   request by scanning hook source — the profile even shows it regex-matching for `ctx.url`. Something
   in `validationDefaults`'s shape makes it provide the full context, cookie jar included.
   **The exact trigger was not isolated**: aliasing `ctx`, computed reads and writes, a rest-spread
   `onError` and touching `body`/`query`/`params` are each free in isolation (+0.00 to +0.03).
   Whoever implements this should bisect the real hook rather than trust these reproductions.
   Worth **~0.69 µs**, the single biggest win.
3. **Check the level before building the fields object** (`logger.enabled('info')`, or pass a thunk).
   Worth ~0.39 µs and ~660 B/request when logging is off; when it is on, the object is needed anyway,
   so the win is only the allocation on dropped lines.
4. **Context:** nothing to remove — `currentUser()`, `transaction()`, `logger` and the `requestId` in
   every error body all need it. The header write could move into an existing hook rather than its own.
5. **Keep the start time on the request context** (already allocated) instead of a second `WeakMap`,
   and register the timeout closure only when a timeout is configured. Worth ~0.2 µs.

### Achievable floor

| Scenario | Today | Floor with 1-3, 5 |
|---|---|---|
| Logging on (production) | ~4.7 µs (socket) | **~3.8 µs** — cookies 0.69 + timeout/WeakMap 0.2 |
| Logging off | ~4.7 µs | **~2.8 µs** — the above plus the response hook |

Against the budget adopted in ADR-029 (**< 10 µs**), none of this is urgent: the build has about 2×
headroom today. Fix 2 is the one worth doing on its own merits — a framework parsing cookies on every
request of an app that never uses them is wrong regardless of the microseconds.

- **Recommendation:** take **fix 2** (the cookie parsing) as a Phase 5 task with its own bisect, and
  **fix 3** opportunistically, since checking the level first is better code either way. Leave 1, 4
  and 5: 1 adds a config-dependent code path for a case (logging off) that production does not run,
  and 4 and 5 are worth 0.2 µs together. Do not reopen route-level compilation.
- Not in this spike: the socket-vs-in-process difference beyond confirming it is ~0.9 µs, and
  Elysia's own context-inference rules upstream.

### What fix 2 turned out to be (implemented)

The spike could not isolate the trigger; bisecting the real module found it. It was **not** the
`onTransform` (+0.09 µs on its own) but one line of the `onError` handler:

```ts
.onError({ as: 'global' }, ({ code, error, set, ...request }) => {
  …
  const issue = locatePropertyError(e, request as never)   // the whole context, passed on
```

Elysia decides per route what to put in the context. A rest spread that is only *read* is free
(+0.015 µs); one that **escapes into a call** makes Elysia build the complete context — cookie jar
included — on every request of that route, whether or not anything ever looks at a cookie.
`spikes/profile/bisect.ts` reproduces it in three variants: `rest-unused` +0.015, `rest-passed-on`
**+0.861**, `named` +0.020.

The fix names the two properties the call actually needs:

```ts
.onError({ as: 'global' }, ({ code, error, set, query, params, request }) => {
  …
  const issue = locatePropertyError(e, { query, params })
```

Measured: the validation layer fell from **+1.75 to +0.36 µs** over a socket and from +1.10 to
+0.14 µs in process; the full stack from ~4.7 to **3.92 µs** over plain Elysia. No behaviour change
— `/loans?page=0` still reports `path: 'page'`, which is the test that exercises exactly this path.

**The general rule, now a comment in `validation.ts` and in `conventions.md`:** in a Temenos hook,
name every context property the handler uses. Never rest-spread the context and pass it on.

**Audit of the rest of `src/elysia/` (2026-12-10): no other instance.** Every other hook names its
properties (`{ request, set }`, `{ code, error, set }`, `{ request, set, responseValue }`,
`async ({ request })`, and the macro hooks). Three hooks take the context as one parameter and
destructure it inside — `validation.ts` `onTransform`, `logging.ts` `onAfterResponse`, `auth.ts`
`requireLogin` — which is **not** the bug: aliasing alone measures free (+0.015 µs), only passing the
object on triggers it (+0.861). `spikes/profile/cookie-audit.sh` confirms it by profile: every layer
reports **0 %** CPU in Elysia's cookie functions, and the detector reads **70 %** on the known-bad
shape, so the clean result is trustworthy. Isolated per-layer cost after the fix (in-process, over
plain Elysia): context +0.49, logging +0.97, auth +0.19, timeout +0.11, validation +0.09,
errors +0.02, response +0.02.

## ADR-031: `resource()` (Phase 2)

- Date: 2026-12-10
- Status: **accepted and shipped.** The `.d.ts` blocker is solved (see "How the type size was
  fixed"); `resource()` is exported from `@temenos/drizzle` and DESIGN §3, §7 are updated.
- Placement: **`@temenos/drizzle`**, approved by the owner before implementation, on ADR-028's
  reasoning — it builds schemas with `fromTable`, lists with `paginate`, and runs
  insert/update/delete on a Drizzle table, so core would have to import an ORM. DESIGN §3 moves
  `resource` out of the HTTP row when it ships.
- Verified: a later route with the same method and path **replaces** a generated one (DESIGN §7),
  and the route table keeps one entry — so `resource(...).get('/', ...)` overrides natively, no
  framework support needed.
- Decisions:
  1. **Prefix (addition, DESIGN gives none):** the table's name (`books` → `/books`), overridable
     with `prefix`. `tag` follows `routes()`.
  2. **`access`:** `'public'` and a role become route options (the `public`/`role` macros, so the
     check runs before validation, ADR-023); `{ owner: column }` becomes a `where` on the list and a
     403 check on the row elsewhere; a function is checked against the loaded row. **A function on
     `list` or `create` throws at startup** with a message saying to use `{ owner }` or `routes()`:
     a list is paginated in the database, so rows cannot be checked one by one without breaking the
     count.
  3. **Owner columns are server-owned (addition):** any column named by an `{ owner }` rule is kept
     out of the create and update inputs and filled from `currentUser()`. Without this a hidden
     NOT NULL owner column made `create` impossible — found by a test, not by reading.
  4. **Defaults from the table:** `hide` drops columns from responses *and* inputs; create and
     update inputs additionally drop the primary key and the framework's own columns
     (`createdAt`, `updatedAt`, `deletedAt`, `version`, `createdBy`, `updatedBy`).
  5. **Soft delete and versions are automatic:** `DELETE` sets `deletedAt` when the table has
     `softDelete()` and deletes otherwise; `PATCH` goes through `updateVersioned()` when the table
     has `version()`, so a concurrent edit is `409 STALE_VERSION`.
  6. **One unbroken chain.** The five routes are built in a single expression, because a branch
     makes the instance type a union that a typed client cannot index. `operations` has to branch,
     so its result is cast to the full chain's type: the excluded routes are **not registered**
     (asserted against the route table) but the type still names them, so calling one is a 404
     rather than a type error. `operations` is for read-only resources, not fine slicing.
  7. **Literal types for the path.** `PrimaryKeyOf<T>` and `PrefixOf<T, Options>` recover the key
     and prefix as literal types; without them the generated `/:id` path types as `string` and Eden
     cannot find the route at all.
- **The blocker:** `tsc` fails on the emit with **TS7056** ("the inferred type of this node exceeds
  the maximum length the compiler will serialize"). Exporting the four internal types it also asks
  for (`Duration`, `CacheOptions`, `ErrorResponses`, `ErrorsInput`, TS2883) clears those errors but
  **not** TS7056 — verified. Core is unaffected because users build their chains in their own code;
  `resource()` builds the chain inside the library, so the type must be serialised.
  Until it is solved, `src/resource.ts` is excluded from `tsconfig.build.json` and not re-exported.
- **Known gap even when it ships:** the request body of `create`/`update` types as `unknown`. The
  schema is right at run time (`required: ['body']`, tested), but the conditional type that selects
  it stays deferred while the table is generic. Responses, path params and the query are all typed
  (pinned in `test/types/resource.types.test.ts`).
### How the type size was fixed

Bisected rather than guessed, and the first two hypotheses were both wrong:

1. **Not route count.** A chain of one route failed exactly as five did, so splitting into
   instances merged with `.use()` — the obvious fix — would not have helped.
2. **Not `routes()`.** Returning `base` alone emitted cleanly, so the prefix and macro generics
   were never the problem.
3. **It was the list route alone.** `delete`, `view` and `create` each emitted cleanly; only
   `list` failed. Its query type is `ListQuerySchema<Item, Browsing<Options>>`, which types every
   filter field by indexing the item schema's properties — and the item schema is itself a
   conditional over the table. Serialised with both generics deferred, one route exceeded the limit.

**The fix:** a resource declares its query as a compact exported type (`ResourceQuery`) instead of
the one `listQuery()` infers. The runtime schema is unchanged — `listQuery()` still builds it, so
validation, coercion and the API reference are exactly as before — only the declared type is
compact. Cost: `filter` values are not typed per column for a resource (a hand-written `listQuery`
route still types them). An invalid value is still a `400`.

That alone removed every TS7056 **and** every reference that had made `ListQuerySchema` and its
helpers unnameable, so none of them became public. Four core types did have to be exported for the
plugin's declarations to name them — `Duration`, `CacheOptions`, `ErrorResponses`, `ErrorsInput`,
all referenced by `routes()`' return type — approved by the owner. Any plugin that builds routes
with `routes()` will need them, so Phase 4's plugins get them for free.

The emitted `plugins/drizzle/dist/resource.d.ts` is about 31 KB.

## ADR-032: `defineFactory`, `defineSeed` and `testApp({ database: 'rollback' })` (Phase 2)

- Date: 2026-12-10
- Status: accepted. Two moves out of DESIGN §3 approved by the owner before implementation, and one
  addition to §20 (`ready()`), also approved. Marked choices can be vetoed.
- **Placement:** `defineFactory` and `defineSeed` go to **`@temenos/drizzle`** (DESIGN §3 listed
  `defineFactory` under `temenos/testing`): both insert rows, so core would have to import an ORM —
  the fourth application of ADR-028's rule. `testApp({ database: 'rollback' })` stays in **core**:
  it only ever uses the `Database` contract's `transaction`, so it works for any provider.
- Decisions:
  1. **Rollback holds one transaction open** for the life of the test app: the provider's
     `transaction()` callback waits on a promise and throws a private symbol at the end, so the
     provider rolls back through its own code path rather than Temenos issuing SQL.
  2. **Requests join it in `onTransform`, not `onRequest`.** A plugin starts in its own
     `onRequest`, which runs *after* `createApp()`'s, so the `Database` provider does not exist yet
     at that point. `onTransform` runs after every `onRequest`, and still before the handler.
  3. **`ready()` (addition to DESIGN §20):** without it only requests join the transaction, and a
     factory called between requests commits for real — silently. `await t.ready()` starts the
     plugins and opens the transaction, so the test body joins too.
  4. **The transaction map is shared, not assigned.** `testApp()` enters a context for the test
     body synchronously, in the caller's own frame, carrying an **empty map** that is filled when
     the transaction opens. `AsyncLocalStorage.enterWith` inside an async method does not reach the
     caller after an `await`, so handing out one map early is what makes `ready()` work at all.
  5. **The throwaway request that starts the plugins runs inside `runWithContext`.** Its request
     hook calls `enterWith`, which otherwise takes the store away from the test body for the rest of
     its scope — the bug that made the first two attempts at `ready()` silently commit.
  6. **`defineFactory(db, table, builder)` takes `db` first** (DESIGN showed two arguments). A
     factory runs outside a request, where `provider(Database)` has no context to resolve from; the
     wrapped `db` the user already exports works everywhere and follows an open transaction, which
     is exactly what makes rollback undo factory rows. `fake` is deterministic from `seq`, so a
     failing test repeats.
  7. **`defineSeed(name, run)`** returns `{ name, run }` for `tmn db seed` to find (Phase 6). The
     name is required so the CLI can report which seed failed.
- **Test infrastructure:** the suite now runs 77 files concurrently, each with its own pooled
  client — about 27 clients — which exceeded Postgres's default `max_connections` of 100 and failed
  9 unrelated tests with "sorry, too many clients already". `docker-compose.yml` sets
  `max_connections=300`. Worth remembering: a DB test failing for no obvious reason may be this.
- Not in this task: `tmn db seed` wiring (Phase 6), `t.users.create()`, `t.time` and
  `t.webhooks` (DESIGN §20, later phases).

## ADR-033: Database health check (Phase 2)

- Date: 2026-12-10
- Status: accepted. No public API change: `definePlugin`'s `health` field (ADR-018) and the
  registry's `checkHealth` already existed; this is the piece ADR-025 deferred ("No `health` yet:
  it comes with the `/ready` task").
- Decision: `drizzle(db)` declares `health` as the same `ping` its `Database` provider exposes —
  one `select 1`. `checkHealth()` reports `{ plugin: 'drizzle', ok: false, error }` when it throws,
  with the driver's own message, so a failing database says why rather than just failing.
- **`/ready` itself is a Phase 5 task.** The route does not exist yet; this task supplies what it
  will read, and `checkHealth()` already walks every started plugin's `health`. Phase 5 turns that
  into the route and decides the status code (503) and whether the body names the plugins.
- Tested against real Postgres both ways: reachable → `ok: true`; a client pointed at a dead port →
  `ok: false` with the reason. Only *started* plugins are checked, so the test makes one request
  first — plugins start on the first request or `listen`, whichever comes first (DESIGN §19).

## ADR-034: Packaging smoke test (Phase 3)

- Date: 2026-12-10
- Status: accepted. No API change; adds `bun run pack:smoke`.
- Context: `pack:check` (`npm pack --dry-run`) has never run — `npm` is not installed on this
  machine — so after three phases nothing had verified what a user actually gets. And
  `npm pack --dry-run` only lists files: it cannot catch a broken exports map, a missing `.d.ts`,
  or an Eden type that degrades to `any` once it crosses the package boundary.
- Decision: `scripts/pack-smoke.sh` packs both packages with Bun, installs the **tarballs** into a
  project **outside the workspace** (so no path mapping can hide a problem), then type-checks and
  runs a consumer that imports from every subpath — `temenos`, `temenos/schemas`, `temenos/time`,
  `temenos/testing`, `@temenos/drizzle`, `@temenos/drizzle/columns` — builds a table with every
  column helper, mounts `routes()` and `resource()`, and calls a `treaty` client.
  `--lib-check` additionally type-checks our own `.d.ts` files.
- **Result: packaging is sound.** Zero errors for a normal consumer, every subpath resolves at run
  time, `resource()` generated its five routes alongside a hand-written one, login-by-default
  answered 401, and the `@ts-expect-error` guards fired — so **Eden types survive the package
  boundary**, which is what the 31 KB `resource.d.ts` was most at risk of losing.
- **Found: our `.d.ts` files do not satisfy Elysia's `MetadataBase` under `skipLibCheck: false`**
  (`temenos/dist/elysia/macros.d.ts`, `routes/routes.d.ts`, `@temenos/drizzle/dist/resource.d.ts`).
  Root cause is one line: the `errors` macro's declared return,
  `(input: Input) => { readonly response: ErrorResponses<Input> }`, is not assignable to Elysia's
  `MacroProperty`. Run time is unaffected (ADR-004's typed error codes work, and the behaviour and
  type tests prove it); only a consumer who turns `skipLibCheck` off sees it, and then it is an
  error inside **our** package, which is the worst place for one.
  `skipLibCheck: true` is the common default and what this repo uses, so it is not urgent — but it
  is a defect in shipped public types and it is now a Phase 3 task.
- Note: `pack:check` stays as it is. `pack:smoke` is the stronger check and does not need npm;
  installing npm to run `npm pack --dry-run` would add nothing this does not already cover.

## ADR-035: The `errors` macro's declared return (Phase 3)

- Date: 2026-12-10
- Status: accepted. No public API change — the macro's behaviour and the route options are
  unchanged; only the declared return type moved.
- Context: ADR-034's smoke test found that `temenos/dist/elysia/macros.d.ts`,
  `routes/routes.d.ts` and `@temenos/drizzle/dist/resource.d.ts` fail to compile for a consumer
  with `skipLibCheck: false` — an error **inside** our package, which a user cannot work around.
- Cause: Elysia accepts `response` from a macro at run time (ADR-004 built the typed error codes on
  that) but does not declare it on `MacroProperty`, whose members are **all optional**. A bare
  `{ response }` therefore shares no property with `MacroProperty` and trips TypeScript's weak-type
  rule. It never showed up in the repo because the rule only bites where the type is written out —
  in an emitted `.d.ts`, with lib checking on.
- Decisions:
  1. The macro declares its return as `{ response: ErrorResponses<Input>; seed?: undefined }`.
     `seed` is Elysia's own deduplication hint and is never set at run time; it exists purely to
     give the type one member in common with `MacroProperty`.
  2. **Rejected: intersecting with the whole `MacroProperty`.** It fixes the `.d.ts` too, but it
     widens the route options enough that an **unknown route option stops being a type error** —
     `routes.types.test.ts`'s `@ts-expect-error` for `{ ratelimit: 1 }` went unused. Caught by the
     existing type tests, which is the reason they exist.
  3. **Regression guard:** `bun run pack:smoke --lib-check` now **exits non-zero** when our own
     `.d.ts` files have errors, instead of printing them. A type-level test inside the repo cannot
     catch this (the weak-type rule only fires on the written-out type), so the gate has to run
     against the built packages.
- Verified: all three files compile under `skipLibCheck: false`; the consumer still type-checks and
  runs; `test:types` passes, so ADR-004's typed error codes are intact.

## ADR-036: The `Auth` contract, finalized (Phase 3)

- Date: 2026-12-10
- Status: accepted. One removal from DESIGN §12 approved by the owner; the rest implements §12 as
  written.
- Decisions:
  1. **`getSession(request) → AuthSession | null`**, where `AuthSession` is `{ user, session? }`.
     DESIGN §12 always said `{ user, session }`; the implementation had only `user`. Temenos does
     not read `session` — it is there so a provider can return its natural shape (Better Auth
     returns a session alongside the user) without casting.
  2. **`roles(user)` is now wired.** It was declared and never called: `rolesOf()` read the user's
     own `role`/`roles` field and nothing else, so a provider that keeps roles in a join table or a
     token claim had no way in. The `role` option and `resource()`'s `access` now ask the provider
     first and fall back to the user's fields.
  3. **`mount()` removed.** It cannot work: a provider registers during plugin `setup`, which runs
     on the **first request**, by which time the app's routes are compiled. `definePlugin`'s
     `routes` field already does this correctly at `.use()` time and is tested. Keeping a member
     core never calls would be decoration a provider author could wire up wrongly with no error.
     DESIGN §12 updated.
  4. **`cookieBased` stays** unused for now; the CSRF task later in this phase is what reads it.
- Augmentation: already worked and was tested; the type test now also covers the contract, so an
  app's own `AuthUser` flows into `getSession`, `roles()` and a provider's own object, and a role
  outside the app's union is a type error there too.
- Note for `@temenos/better-auth` (next task): its routes go in the plugin's `routes` field, and
  `cookieBased: true` is what will turn on CSRF.

## ADR-037: `@temenos/better-auth` (Phase 3)

- Date: 2026-12-10
- Status: accepted. One core bug fix (below); no public API change beyond the new package.
- Verified against better-auth **1.7.30** (latest, not deprecated) rather than from memory, which
  DESIGN §12's `[VERIFY]` asked for: `auth.handler(request) => Promise<Response>` is the whole
  surface a host needs, `auth.api.getSession({ headers })` returns `{ user, session } | null`, and
  `auth.$context` exposes `runMigrations()`. It runs on `bun:sqlite`, so the tests use a real
  instance, not a fake.
- Decisions:
  1. **`betterAuth(auth, { prefix })`** takes the instance the user built. `better-auth` is a
     **peer** dependency: users configure it themselves, as with `drizzle-orm`.
  2. **Routes go in the plugin's `routes` field** (ADR-036), mounted as a plain
     `new Elysia({ prefix }).all('/*', …)` — **not** `routes()`. These are the login routes, so
     requiring a login would be circular, and Better Auth owns the paths and their shapes.
     Default prefix `/api/auth`, which must match Better Auth's own `baseURL` path.
  3. **No `roles()`.** Better Auth's admin plugin puts `role` on the user and the contract already
     falls back to that (ADR-036), so implementing `roles()` would only get in the way.
  4. **`cookieBased: true`** — Better Auth keeps the session in a cookie. That is what will turn on
     the CSRF checks later in this phase.
- **Core bug found and fixed:** Temenos's response defaults rewrote **any** POST answering `200`
  into `201`, including one from a mounted third-party handler — so Better Auth's sign-up returned
  `201` and its own SDK and OAuth callbacks would have broken. `responseDefaults` now leaves a
  handler that returned a `Response` alone: it chose its own status, headers and body. The same
  applies to a `DELETE` that answers with a body. Regression tests are in
  `response-defaults.test.ts`, where they belong, not only in the plugin's.
  Worth noting the shape of this: the bug was invisible until a real third-party handler was
  mounted, which is the argument for testing a plugin against the real package.
- Not in this task: `@temenos/jwt`, CSRF (reads `cookieBased`), and Better Auth's own Drizzle
  adapter — users wire that in their own `src/auth/auth.ts`, as its docs describe.

## ADR-038: `@temenos/jwt` (Phase 3)

- Date: 2026-12-10
- Status: accepted. DESIGN §12 names the package and nothing else, so its shape was the owner's
  call; `sign()` is the addition they approved.
- Versions checked: `jose` **6.3.1** — latest, not deprecated, **zero dependencies**, typed.
- Decisions:
  1. **`jose`, not hand-rolled.** Bun's `crypto.subtle` can do HS256, but JWKS, RS256/ES256 and key
     rotation would mean writing security-critical verification ourselves — algorithm confusion,
     expiry, claim checks — which is how JWT usually goes wrong. `jose` is a real dependency of the
     plugin (not a peer): users do not configure it, unlike `drizzle-orm` or `better-auth`.
  2. **`jwt({ secret })` or `jwt({ jwks })`**, with optional `issuer`, `audience`, `user()` and
     `token()`. Neither given is a startup error naming both.
  3. **Claims become the user.** `sub` is the id; the registered claims (`iss`, `aud`, `exp`, …)
     are dropped and everything else rides along, so a `role` claim is the role Temenos checks —
     the fallback ADR-036 already built, with no `roles()` needed.
  4. **A rejected token is nobody, not an error.** Forged, expired, `alg: none`, unparseable: all
     return `null` from `getSession`, so the request is a plain `401`. Tested, including the
     `alg: none` forgery.
  5. **Nothing is mounted.** A JWT provider has no routes of its own; an app that runs its own
     login writes the route and calls **`sign()`** (addition, approved). It signs HS256 with `sub`
     and whatever claims the app passes.
  6. **`cookieBased: false`** — a browser does not send a bearer token on its own, so the CSRF
     checks stay off.
- **The contract generalized.** This is the second provider and it needed **no change to the `Auth`
  contract**: `getSession` + `cookieBased` covered it, `roles()` stayed unnecessary because the
  claim fallback did the job, and removing `mount()` (ADR-036) was vindicated — a JWT provider has
  nothing to mount. That is the evidence ADR-036's shape was right, from a provider it was not
  designed around.

## ADR-039: `role` macro and `resource()` access, closed out (Phase 3)

- Date: 2026-12-10
- Status: accepted. No public API change.
- Finding: both pieces already existed (`role` in Phase 1, `access` in Phase 2), and the `role`
  macro was covered. What `resource()`'s `access` lacked was proof: `{ owner }` on list/view/create,
  function rules, role lists and the auth provider's `roles()` had no tests beyond one owner update
  and one role delete.
- Decisions:
  1. **Tests, not rewrites.** `plugins/drizzle/test/access.test.ts` (15 tests, real Postgres, a
     loans fixture): the list shows and counts only the user's rows and cannot be widened by
     `filter` or `search`; 403 on someone else's row, 404 (not 403) on a missing one; the owner is
     filled from the login even when the client sends another; a function sees the stored row and
     a refusal writes nothing; role lists; the provider's `roles()` reaches `resource()`.
  2. **One real defect fixed:** an `{ owner }` column the table lacks was only found on the first
     list request, as a 500. It is now a startup error, like the function-on-list check, and for
     every operation, not just `list`.
  3. **Unchanged, deliberately:** a non-owner gets 403 rather than 404, as DESIGN §12 says. That
     tells a stranger the row exists; an app that minds writes the route with `routes()`.

## ADR-040: Security headers, CORS and CSRF (Phase 3)

- Date: 2026-12-10
- Status: accepted. DESIGN §5 named `security: { cors, csrf, headers }` without shapes; the owner
  chose the minimal, env-driven shape below. New exported types: `SecurityOptions`, `CorsOptions`,
  `CsrfOptions`.
- Decisions:
  1. **Shapes.** `cors: { origins, credentials? }` (no `cors`, no CORS headers), `csrf: false |
     { origins? }` (default: the `cors` origins), `headers: false | { name: string | false }`.
     DESIGN §5 and §16 updated. Hand-written, no `@elysiajs/cors` dependency: the whole thing is
     ~100 lines and its option surface would have become ours.
  2. **Validated when the app is created**, per app, in `resolveConfig`: an origin must be an
     origin (a trailing `/` is normalised away, since env URLs have one); `'*'` + `credentials` in
     production is a `TemenosConfigError` naming the fix; `'*'` as a CSRF origin is an error that
     points to `csrf: false`.
  3. **Headers and CORS live in `onRequest`, on `set.headers`.** Every response path merges it,
     including errors, 404s and a handler's own `Response` (a test per path). A preflight is also
     answered there, before routing, so it needs neither a login nor a route. A disallowed origin's
     preflight gets 204 with no allow headers, which is how browsers read "no".
  4. **CSP is `default-src 'none'; frame-ancestors 'none'`, skipped on the docs path** (the API
     reference is a page with scripts). A user-set CSP follows the same rule.
  5. **`'*'` with credentials outside production echoes the caller's origin**, because browsers
     reject a literal `*` with cookies; production refuses to start instead.
  6. **CSRF is an `onTransform` global hook**, so it runs before body validation (a cross-site
     caller learns nothing about the schema). It applies only when all hold: unsafe method, a
     `cookie` header, and the auth provider says `cookieBased`. Origin → Referer → if neither, pass
     unless `Sec-Fetch-Site` is `cross-site`/`same-site`. Same origin is compared on host
     (`Host` header, else the URL), so it works behind a TLS-terminating proxy.
  7. **`csrf: false` is a route macro** that records `detail['x-csrf'] = false`; the hook finds it
     by method + route, cached, the way `requireLogin` finds `public`. It appears in the OpenAPI
     operation as a vendor extension, like `x-roles`. There is no `csrf: true`.
  8. **`SameSite` is the provider's.** DESIGN §16 said "`SameSite=Lax`", but the cookie is set by
     Better Auth, not by us; recorded as the provider's job.
- Known limit: the opt-out lookup uses method + route pattern, so two routes with the same pattern
  in different guards share one answer (same limit as `public`).

## ADR-041: Rate limiting and `trustProxy` (Phase 3)

- Date: 2026-12-11
- Status: accepted. DESIGN named `security.rateLimit` and `trustProxy` without shapes; the owner chose
  on by default at 300/min per IP, and `trustProxy: boolean | number`. New exported type:
  `RateLimitOptions`. No 429 exception class was added (none was asked for): the limiter throws
  `HttpException(…, 429, { code: 'RATE_LIMITED' })`.
- Decisions:
  1. **On by default.** `{ max: 300, per: '1m', by: 'ip' }`; `false` turns it off. Validated at
     `createApp()` (whole `max` ≥ 1, a real duration, `by` is `ip` or `user`).
  2. **The route option replaces the default for that route, with its own counter.** Alternatives
     (both must pass; or add to it) double-count and are harder to explain. `rateLimit: false`
     exempts. The macro validates when the route is declared and writes `detail['x-rate-limit']`
     (shown in OpenAPI, found by method + route, cached — the `csrf`/`public` mechanism).
  3. **The default counts a client across all routes** (one key per client), a route's own limit
     counts per client per route. `by: 'user'` uses `currentUser()`, falling back to the address.
  4. **A global `onTransform`, registered after the user is resolved**, so it counts before login
     check and validation: a `401` or `400` still costs budget (a test pins `[401, 401, 429]`).
     Known gap: paths with no route never reach it, so 404 scans are uncounted.
  5. **Fixed windows**, not sliding: a client can burst up to 2× at a boundary, in exchange for exact
     `Retry-After`/`RateLimit-Reset`. Headers: `RateLimit-Limit/Remaining/Reset` on every response,
     `Retry-After` on 429.
  6. **`trustProxy` counts from the right.** Default `false` ignores `X-Forwarded-For`; `true` = 1;
     `n` takes the entry n from the right (the last proxy's observation; the left is client-typed).
     Fewer entries than proxies falls back to the connection. The address comes from
     `server.requestIP`; with no socket (`app.handle` in tests) it is `'unknown'`, one shared bucket.
  7. **A store seam, memory only.** `hit(key, windowMs)` may return a promise; the limiter awaits only
     then, so the memory store costs no promise per request. The Cache contract has no atomic
     increment, so Phase 4's Redis store needs either a contract addition (owner approval) or its
     own store hook — decide there. Design says a down Redis allows the request.
  8. **Cost:** in-process, `app.handle` of an empty public route, about 1–3 µs over rate limiting
     off (noisy, three runs: 0.8, 2.9, 3.1). Not re-measured over a socket with `wrk`; the
     ADR-029 budget (< 10 µs for the framework) is assumed to hold, to be confirmed in Phase 5.
- Memory: one entry per active client and window, swept at most once a minute from a request;
  bounded by the number of distinct clients in a window.

## ADR-042: `temenos/crypto` and key rotation; `encrypted()` finished (Phase 3)

- Date: 2026-12-11
- Status: accepted. DESIGN named a "crypto helper" and `security.encryptionKey` without paths or
  shapes; the owner chose the `temenos/crypto` subpath and env-only keys. Public additions:
  `temenos/crypto` (`hash`, `verify`, `encrypt`, `decrypt`, `reencrypt`). Removed:
  `encrypted(name, { key })` and its `EncryptedOptions` type (ADR-027 called them provisional) and
  `security.encryptionKey` (never built).
- Decisions:
  1. **A subpath, not a root export**: `crypto` would shadow the Web `crypto` global in any file
     that imported it. Added to `exports`, the build entries, the docs/plugin tsconfig paths and the
     pack smoke test.
  2. **Env is the one key source.** A column has no app to read an option from, and a seed or job
     encrypts outside any request, so a per-app option could never reach it. `ENCRYPTION_KEY`
     encrypts; `ENCRYPTION_KEYS_PREVIOUS` (comma list) only decrypts. 32 bytes, base64 or hex,
     parsed once per distinct environment value (the cache key is the raw text, so a change is
     picked up and tests can swap keys). Errors are `TemenosConfigError`, name the variable (and the
     entry number), and never print key material.
  3. **Format `v2:<key id>:<iv>:<tag>:<data>`**, each base64; the key id is the first 8 hex of the
     key's SHA-256. Decrypt picks the key by id (no trial decryption, and "which key is missing" can
     be said in the error). `v1` values from the first `encrypted()` have no id: they are tried
     against every key, and `reencrypt()` upgrades them. A tampered value, an unknown key id and
     text that was never encrypted are three different errors.
  4. **`reencrypt(value)`** is the rotation tool: current-key values come back unchanged, so a
     re-run is harmless. No CLI yet (`tmn` is Phase 6).
  5. **`hash`/`verify` wrap `Bun.password`**, argon2id (Bun's defaults for cost). `verify` returns
     `false` for a malformed hash rather than throwing, so a login route cannot be made to 500
     with a crafted stored value; it reads bcrypt too, for migrating users.
  6. **Sync `encrypt`/`decrypt`**: `node:crypto` AES-GCM is synchronous, and Drizzle's `toDriver`
     / `fromDriver` cannot await.
- Not done: encrypting `pii`/`encrypt: true` schema fields automatically (DESIGN §10 names the
  flag; only the column exists); a `tmn` command to re-encrypt a table.
- A defect from the previous task found on the way: `routes.types.test.ts`'s new `rateLimit` case
  declared an invalid option at module level, which `tsc` accepts under `@ts-expect-error` but
  `bun test` runs and throws. It was committed unnoticed because only `test:types` ran after
  adding it. Now inside a never-called function. Lesson: run `bun test` after editing a type test.

## ADR-043: `verifyWebhook` and the `webhook` route option (Phase 3)

- Date: 2026-12-11
- Status: accepted. DESIGN named `verifyWebhook(provider, secret)` and nothing else; the owner chose
  it as a **route option plus an export from `temenos`**, with presets **stripe, github, razorpay,
  standard**. Public additions: `verifyWebhook`, types `WebhookProvider`, `WebhookOptions`,
  `WebhookGuard`; route option `webhook`.
- Verified against current sources (not memory): Stripe docs + stripe-node `Webhooks.ts` (key is the
  whole `whsec_…` string, content `t.body`, scheme `v1`, 300 s default tolerance); GitHub docs
  (`X-Hub-Signature-256`, `sha256=` + hex, `X-GitHub-Delivery`, and the documented test vector,
  which is a test here); Razorpay docs (`X-Razorpay-Signature` hex HMAC of the raw body,
  `x-razorpay-event-id`); Standard Webhooks spec + Svix docs (`id.timestamp.body`, base64, key =
  base64 of the part after `whsec_`, space-delimited `v1,<sig>` list, `webhook-*` or `svix-*` names;
  Resend sends `svix-*`). **Not confirmed from a page:** Stripe's output encoding (hex; stripe-node's
  `CryptoProvider` was not read, but every example in Stripe's docs is 64 hex characters).
- Decisions:
  1. **Raw bytes via the macro's `parse` hook** (spike: `request.text()` in `beforeHandle` fails
     with "Body already used"; `onParse` can keep the bytes and still return parsed JSON, so body
     schemas keep working). Verified over `arrayBuffer()` bytes, not decoded text.
  2. **Fail closed.** Elysia skips `parse` when a request has no body or content type, which would
     be a bypass. So `parse` verifies and records the outcome, and `transform` (before validation)
     either throws the recorded error or, if `parse` never ran, reads the body and verifies there.
     A test sends an unsigned bodiless POST. Errors thrown from `parse` become a generic 400 in
     Elysia, so `parse` records them and `transform` throws the real `401`.
  3. **Order: signature, timestamp, replay**, so an unsigned caller learns nothing of the rules.
     Codes `INVALID_SIGNATURE`, `WEBHOOK_EXPIRED`, `WEBHOOK_REPLAYED`, all 401 (exit criterion).
     Constant-time compare (`timingSafeEqual`); any one of several signatures or secrets matches.
  4. **Replay key** is the provider's delivery id (`webhook-id`, `X-GitHub-Delivery`,
     `x-razorpay-event-id`) or, for Stripe, the matching signature itself (same body and timestamp
     give the same signature). `tolerance` (default 5 min / 24 h for providers that sign no time)
     is both the timestamp window and how long a delivery is remembered.
  5. **A failed delivery is not remembered.** Providers retry failures with the same id, so
     reserving the id at verification would turn every retry into a "replay". The key is released
     when the app's error handler runs (before the response is sent) and, for error statuses
     returned without throwing, in `afterResponse` (which runs after `handle()` returns, so a
     retry arriving within microseconds could still race it; real retries are seconds apart).
  6. **Implies public and `csrf: false`** through the route's `detail` (`security: []`,
     `x-csrf`), the mechanism `public` and `csrf` already use; written to OpenAPI as `x-webhook`.
  7. **Memory store, per guard** (one route), swept at most once a minute. Moves to the Cache
     contract with Phase 4 so it holds across instances (documented).
  8. **No `resolve: () => ({ user: undefined })` in the macro, unlike `public`** — see the finding.
- **Finding (pre-existing defect; fixed afterwards in ADR-045, so decision 8 no longer applies):** the route-level `public` option collapses the
  handler context. `.post('/', ({ body }) => body.type, { public: true, body: t.Object(...) })`
  types `body` as `never` (and `params` as wrong), because the macro's `resolve` returns
  `user: undefined` while `routes()` resolves `user: AuthUser`: TypeScript reduces an intersection of
  object types whose property is a unit type (`undefined`) on one side and an object on the other to
  `never`. Module-level `routes(prefix, { public: true })` is fine, and so are public GETs without
  params. It was never caught because no type test combined route-level `public` with a body or
  params. Needs its own spike: the `user` typing has to stop being an intersection (for example by
  typing `user` as `AuthUser | undefined`-free per route through `routes()` alone). Webhook routes
  avoid it by living in a `public: true` module, which the docs and AI kit say.
- Known limits: 3 retried-too-fast race above; replay memory is per process; Stripe's encoding is
  from docs examples; no `t.webhooks.<provider>()` signing helper yet (DESIGN §20, Phase 6/testing).

## ADR-044: Body size limit (Phase 3)

- Date: 2026-12-11
- Status: accepted. DESIGN named `bodyLimit` without a type or default; the owner chose
  `createApp({ bodyLimit })` plus a `bodyLimit` route option, 1 MB default. Public additions: the
  option, the route option, and the type `Size` (bytes or `'512kb'`/`'1mb'`/`'1gb'`).
- The request timeout half of the task was already done in Phase 1 (30 s, `timeout` route option,
  408, tested in `routes.test.ts`); this task only adds the size limit and a test that both apply.
- Decisions:
  1. **Based on `Content-Length`, in two steps.** Before routing (`onRequest`): refuse anything over
     the *largest* limit in the app (the app default or the biggest route override, found on the
     first request when routes are final), so a hopeless body is never read. After routing
     (`onTransform`): the route's exact limit. 413 `PAYLOAD_TOO_LARGE` through the standard error
     shape, with `details.limit`. The route's limit is in OpenAPI as `x-body-limit`.
  2. **Chunked bodies (no `Content-Length`) are not counted.** Counting needs the body stream, which
     Elysia's parsers consume themselves; replacing them would mean reimplementing JSON/form/text
     parsing. Bun's own `maxRequestBodySize` (128 MB by default) is the only cap on them. Setting it
     from the app limit was rejected: it is fixed when the server is created, before route overrides
     are known, so an upload route could never exceed it. Documented. A hand-made `Request` in
     `app.handle()` has no `Content-Length` either, so the limit is not enforced in such a test
     unless the test adds the header (verified over a real socket too).
  3. **Why not `serve.maxRequestBodySize` alone:** Bun answers its own 413 outside the error shape,
     and only for real traffic, not in tests.
- Open: a streaming cap for chunked bodies (would need a counting wrapper around the request body).

## ADR-045: A route-level `public` no longer collapses the handler's types (Phase 3)

- Date: 2026-12-11
- Status: accepted. Fixes the defect recorded in ADR-043, at the owner's request. A small public
  behaviour change at the type level only: see 2.
- The defect: `{ public: true, body }`, `{ public: true }` on a route with `params`, and the same
  with `query`, typed the handler's `body`/`params`/`query` as `never`. Never caught: no type test
  combined route-level `public` with any schema.
- Cause (read from Elysia's own types, not guessed): a route's macro context is merged as
  `Singleton['resolve'] & MacroContext['resolve']`, a plain intersection. The base module resolves
  `user: AuthUser` and the `public` macro resolved `user: undefined`; an intersection of object
  types with a unit-typed (`undefined`) discriminant property whose types are disjoint reduces to
  `never` as a whole, taking `body` and `params` with it.
- Decisions:
  1. **The macro resolves `user: never` instead of `undefined`.** `AuthUser & never` does not
     trigger the whole-object reduction, so every other part of the context keeps its type. Tested
     for body, params and query, next to a login-required route that keeps `AuthUser`
     (`public-route.types.test.ts`, which fails on the old code with six errors).
  2. **What changes for users:** on a *route-level* `public` route `user` is typed `never`, not
     `undefined`. Using it is still a compile error (`user.id` fails), and `currentUser()` is
     still the answer, so nothing that compiled before and was correct stops compiling. A
     *module-level* `routes(prefix, { public: true })` still types `user` as `undefined`
     (a conditional type in `routes()`, no macro intersection). The run-time value is `undefined`
     either way. Alternatives rejected: `user: AuthUser | undefined` from the macro (intersects to
     plain `AuthUser`, a type that lies); a branded object type (reduces through its own
     discriminant property). There is no way to express "`undefined` here, `AuthUser` there"
     through Elysia's intersection merge.
  3. **The `webhook` option uses the same `user: never`** (ADR-043 had to omit it), so webhook routes
     no longer need a `public` module for correct types; docs and the AI kit say so.
- Lesson: a type test for every combination of a route option with a schema, not only the option
  alone.

## ADR-046: `event`, `emit`, `on` with a transactional outbox (Phase 4)

- Date: 2026-12-11
- Status: accepted. Adds `event`, `emit`, `on` (DESIGN §3, already listed) and, in `@temenos/drizzle`,
  `outboxTable()` and the `outbox` option of `drizzle()`. The owner chose durability: asked how this
  works "at a production level", so the in-memory outbox first proposed was dropped.
- Decisions:
  1. **The outbox is a table in the app's own database**, written through the open transaction, so an
     event exists exactly when the data it describes was committed. `DatabaseProvider` gets an
     optional `outbox: OutboxStore` (`write`, `claim`, `complete`, `retry`, `fail`); `@temenos/drizzle`
     implements it in plain SQL. The user adds `outboxTable()` to their schema and migrates it.
  2. **Scope.** `transaction()` gives the outermost call an outbox array (in the request context);
     `emit()` pushes to it. Before commit the entries are written; after commit they are delivered. A
     rollback drops all entries, a rolled-back savepoint truncates to its mark. `emit()` outside a
     transaction writes the event on its own and delivers it.
  3. **Delivery is at least once.** After commit the emitting instance claims its events by id and runs
     the listeners. A relay on every instance (5 s) claims due rows with a 60 s lease using
     `FOR UPDATE SKIP LOCKED`, so two instances never deliver one event at once and a crashed
     instance's events return after the lease. `attempts` counts claims.
  4. **Listeners are isolated** (fire-and-forget, owner's choice): errors are logged, sent to the
     `ErrorTracker`, and never reach the emitter. A failure records `done` (listeners that finished,
     matched by name: `options.name`, else the function name, else `event#n`) so a retry runs only
     the rest. Backoff 10 s doubling to 1 h; 8 tries, then a dead letter (`failed_at`, `last_error`).
     Duplicate names for one event are a configuration error.
  5. **Without an outbox store** events are delivered from memory (no retry, lost on a crash) and
     production logs one warning. Tests and prototypes need no table.
  6. **Payloads are JSON**: cloned through JSON and checked against the schema at `emit()`; dates must
     be ISO strings. Listeners run with the emitter's request id and user id.
  7. **An event is written only if the emitting app has a listener for it.** Listeners and emitters are
     in one app today, so nothing is lost; a cross-service bus (Redis pub/sub, DESIGN §13) changes this
     later.
  8. **Shutdown** stops the relay and waits for deliveries in flight (inside the shutdown timeout)
     before plugins stop. `t.events.flush()` waits for delivery in tests; `database: 'rollback'` undoes
     the stored rows with everything else.
- Notes: with `bun-sql`, a JSON string bound to a `jsonb` column is stored as a JSON *string*; the SQL
  uses `::text::jsonb` (tested with `jsonb_typeof`). `db.execute` returns an array (bun-sql) or
  `{ rows }` (node-postgres); both are read.
- Deferred: the Cache contract's atomic `increment(key, ttl)` for the Redis rate-limit store (Cache task);
  pruning delivered rows (a `retention` cleanup can join the cron task).

## ADR-047: `job`, `queue` and `@temenos/pg-boss` (Phase 4)

- Date: 2026-12-11
- Status: accepted. `job` and `queue` were already in DESIGN §3; this fixes their details. Owner
  answers: with no queue provider jobs run in-process (warn in production); pg-boss uses its own
  connection from a URL.
- pg-boss 12.41.0 read from its installed types: `send` options carry the retry policy
  (`retryLimit`, `retryDelay`, `retryBackoff`), `startAfter` takes a `Date` or seconds, `singletonKey`
  is findable by `findJobs(name, { key, queued })`, `work` hands the handler an array of jobs.
- Decisions:
  1. **`job(name, handler, { retry })` returns an Elysia plugin** (ADR-009) that also carries
     `jobName` and the payload type, so `queue.add(job, payload)` is checked from the handler's
     parameter. No schema: the payload is JSON-cloned at `add` (dates become strings), like events.
  2. **Retry.** `{ attempts, backoff: 'fixed' | 'exponential', delay }`; `attempts` counts every try
     (pg-boss `retryLimit = attempts - 1`). Default 3 tries, exponential, 10 s. Passed to the
     provider on both `add` and `process`. `JobRetry` is a new exported contract type; the `Queue`
     contract's `add`/`process` gain optional `retry` (additive, so no contract version change).
  3. **Registration.** A job registers on app start (or the first request), waits for plugins
     already starting, then hands itself to the provider with `process`, once per provider. Two jobs
     with one name are a configuration error.
  4. **`queue.add` is not in the caller's DB transaction** (the owner chose pg-boss's own connection).
     The documented way to start work after a commit is an event listener, which the outbox makes
     durable. `at` wins over `delay`; `key` is for `cancel` only, adding twice with one key makes two
     jobs and `cancel(key)` removes every waiting one.
  5. **`cancel(key)` has no job name** (as in the design). The pg-boss provider searches the queues
     this process knows; every instance registers the same jobs, so that is all of them.
  6. **Memory fallback**: timers in the process, with the same retry policy, `at`, `delay`, `key`;
     lost on a crash; one production warning. `testApp` still swaps in the recording fake queue, so
     tests decide when work runs; `t.queue.scheduled()`/`run()` accept what `job()` returns.
  7. **Handlers run in a context of their own** (request id, app logger and registry), shared with
     event listeners through `runBound`. Failures are logged and sent to the `ErrorTracker`, then
     rethrown so the provider retries.
  8. **pg-boss plugin**: options `url`, `schema` ('pgboss'), `max` (4), `pollSeconds` (2). Payloads are
     stored as `{ payload }` so any JSON value works. Starts in `onStart`, stops gracefully (25 s)
     in `onStop`. No `health` check yet (the plugin has no handle there); pg-boss errors are logged.
  9. Shutdown stops in-memory jobs after events, before plugins.
- Deferred: `schedule` is on the provider but unused until the `cron` task; a pg-boss health check;
  per-job concurrency and timeouts.

## ADR-048: `cron` with a queue schedule or a Postgres advisory lock (Phase 4)

- Date: 2026-12-11
- Status: accepted. `cron` is in DESIGN §3. Owner chose "queue schedule first, lock fallback".
- Verified: `croner` 11.1.0 (read from its types and run): 5/6/7-field patterns, IANA `timezone`,
  `paused: true` with `nextRun()`; invalid patterns and zones throw. New dependency of `temenos`.
  `pg_try_advisory_xact_lock(hashtextextended(key, 0))` on Postgres.
- Decisions:
  1. **Declaration checks.** The name (like jobs), the expression and the time zone are validated when
     `cron()` is called, so a typo fails at load, not at 06:00. A cron and a job cannot share a name.
  2. **With a Queue provider** the cron is `process`ed and `schedule`d on the queue (pg-boss schedules
     once per slot across instances and retries the run). The handler runs as a job: a context of its
     own, failures logged and sent to the `ErrorTracker`, default retry (3 tries).
  3. **Without one**, each instance arms a timer for the next occurrence (an `unref`ed `setTimeout`,
     waits above 24.8 days made in steps) and tries `Database.tryLock('temenos:cron:<name>')`. The new
     optional `DatabaseProvider.tryLock(key, work)` never waits: it resolves `false` when another
     instance holds the lock. `@temenos/drizzle` implements it with a transaction-level advisory lock,
     released when `work` ends or throws, so a crashed instance never leaves a lock behind.
  4. **Skew window.** A lock alone is released when the run ends, so an instance whose clock is a few
     seconds behind would run the occurrence again. `work` therefore also waits until 5 s after the
     occurrence while holding the lock. Clocks must agree to within that; stricter exactness needs a
     queue. The lock is keyed by name, so a run longer than the interval makes the next occurrence
     skip (no overlap).
  5. **No retry on the lock path**: a failure is logged and reported; the next occurrence runs. Runs
     on a queue are retried.
  6. **No lock available** (no database plugin, or a provider without `tryLock`): every instance runs
     every occurrence, with one warning. A single-instance app works with no setup.
  7. Holding the lock keeps one pooled connection for the run plus the skew window.
  8. Shutdown stops the timers and waits for running occurrences (before jobs). `t.queue.cron` lists
     schedules and `t.queue.run(name)` runs a cron once.
- Deferred: second-precision schedules on the queue path (pg-boss `precision`); catch-up of missed
  occurrences (`skip`, pg-boss's default, applies).

## ADR-049: Mail: `mailTemplate`, `mail.send`/`mail.queue`, Resend (Phase 4)

- Date: 2026-12-11
- Status: accepted. `mail` was in DESIGN §3; `mailTemplate` is new public API. Owner answers:
  `mailTemplate()` objects; `mail.queue(message)`; print to the log in development (no preview
  route); Resend over `fetch` with `apiKey`, `from`, `replyTo`.
- Verified: Resend `POST https://api.resend.com/emails` with `Authorization: Bearer`, JSON `from`,
  `to`, `subject`, `html`, `text`, `reply_to`, and an `Idempotency-Key` header (max 256 chars, kept
  24 h) from its docs; `@react-email/render` 2.3.2 `render(element, { plainText })` run with
  `react` 19.3.1 (it adds `<!DOCTYPE …>` and `<!--$-->` markers to the html).
- Decisions:
  1. **`mailTemplate(name, { props, subject, render, text? })`** returns a frozen object. `props` is a
     TypeBox schema checked at send (a mismatch is a `TemenosConfigError`); `subject` is a string or a
     function; `render` returns a React element or an HTML string. Elements are rendered with
     `@react-email/render`, loaded with a dynamic `import()` so it and `react` are *optional* peers and
     a missing one gives an install hint. The text version comes from `plainText` unless `text` is given.
  2. **Providers receive rendered mail.** The `Mail` contract's `send` message gains optional `from`,
     `replyTo` and `idempotencyKey` (additive); `template` and `props` stay informational, so fakes can
     assert on them.
  3. **`mail` is no longer a plain service proxy**: `send` renders, then calls the provider; with no
     provider it prints (`logger.info`, first 500 chars of text) unless `NODE_ENV === 'production'`,
     where it throws the same "needs a Mail provider" error as before. `mail.send` with no `html` or
     `text` is passed through (the provider decides).
  4. **`mail.queue`** renders now and enqueues the built-in job `mail-send` (registered on first use,
     no `.use()`) with the rendered message, dropping `props` so personal data is not stored twice, and
     a new `idempotencyKey` shared by every retry. Retry: 5 tries, exponential from 30 s. With no queue
     plugin the jobs memory fallback sends it (ADR-047). The job and enqueue code moved from `queue` into
     shared `enqueue()`/`builtinJob()` in `jobs/engine`.
  5. **Tests**: `testApp` keeps the fake mail (`t.mail.sent`); `mail.queue` records a `mail-send` job on
     `t.queue` and `t.queue.run('mail-send')` sends it. `queue` does not send inline in tests: the same
     rule as every other job.
  6. **`@temenos/resend`**: env `RESEND_API_KEY` (secret), options `from` (required), `replyTo`. 429 and
     5xx throw `ResendError` with `retryable: true`; other failures `retryable: false`. Today every
     failure is retried by `mail.queue` (the job layer cannot tell permanent from temporary); the flag
     is for callers of `mail.send`.
- Deferred: a dev preview route; attachments and cc/bcc (add as optional message fields when needed);
  skipping retries for permanent failures; SES and SMTP providers.

## ADR-050: `sms.send`/`sms.queue` and `@temenos/msg91` (Phase 4)

- Date: 2026-12-11
- Status: accepted. No new public names beyond `sms.queue` and the `SmsMessage` type; the call
  shape `sms.send({ to, template, variables })` was already in DESIGN §14. Decisions follow ADR-049
  (no owner question was needed).
- Verified from MSG91's docs (page data): `POST https://control.msg91.com/api/v5/flow`, header
  `authkey`, JSON `template_id` and `recipients: [{ mobiles, VAR1… }]` (mobiles in international
  format with the country code, variables case sensitive and named as in the template); success is
  `{ type: 'success', message: <request id> }`. The sender id belongs to the registered template, so
  the request has none. MSG91 documents no idempotency key.
- Decisions:
  1. **`sms` is no longer a plain proxy** (like `mail`): `send` checks the number is E.164
     (`^\+[1-9]\d{6,14}$`) and that variables are strings, then calls the provider. With no provider and
     `NODE_ENV !== 'production'` it logs the template, variables (so a login code is readable) and the
     **masked** number (`+91••••••3210`); in production a missing provider throws the usual message.
  2. **`sms.queue`** validates now, then enqueues the built-in job `sms-send` (3 tries, exponential
     from 30 s: a late one-time code is useless). With no queue plugin the memory fallback sends it.
     No idempotency key exists, so delivery is at least once; documented.
  3. **`@temenos/msg91`**: env `MSG91_AUTH_KEY` (secret); option `templates` maps app names to MSG91
     template ids, and an unmapped name is sent as the id. `+` is stripped from the number. A 200 with
     `type !== 'success'` is a failure. `Msg91Error` has `status` and `retryable` (429 and 5xx).
  4. Tests: `t.sms.sent` as before; `sms.queue` records an `sms-send` job and `t.queue.run('sms-send')`
     sends it.
- Deferred: Twilio provider; DLT-specific fields; per-message sender id; phone masking in request logs
  (the existing `pii` redaction covers `Phone()` fields).

## ADR-051: Storage: `storage.put` checks, local provider, `@temenos/s3` (Phase 4)

- Date: 2026-12-11
- Status: accepted. `storage` was in DESIGN §3. Owner answers: split the task in two (this one has the
  contract, checks, local provider, S3 and `presignUpload`; the `files` table, orphan cleanup, EXIF
  stripping and scan hook are the next); local provider built into `temenos` and served by a signed-URL
  route; own byte sniffer; checks through `storage.put` options, no new route option.
- Verified: Elysia's `t.File({ type })` already reads the bytes (a PDF sent as `image/png` is a 400
  "Invalid file type" before the handler), which answers the [VERIFY] in DESIGN §15. Bun's `S3Client`
  (`bun-types` 1.4.5): `write(key, data, { type, acl })`, `file(key).stat()/arrayBuffer()`, `delete`,
  `presign(key, { expiresIn, method, type })`, options `endpoint`, `region`, `virtualHostedStyle`.
- Decisions:
  1. **`storage.put(file, { folder, private = true, allow, maxSize })`** reads up to 4 KB of the file,
     finds the type with `storage/sniff.ts` (png, jpeg, gif, webp, avif, heic, pdf, zip, cfb, gzip,
     mp3, wav, ogg, mp4/m4a/mov, webm, svg, text), and throws `PayloadTooLargeException` (413) or
     `UnsupportedMediaTypeException` (415). A declared type that cannot describe the bytes is a 415
     even with no `allow`; a declared type that fits (docx for a zip, csv for text) is kept as the
     stored type; bytes with no known signature cannot pass an `allow` list. The key is always random
     (`folder/<uuid>.<ext>`); the provider contract still accepts a `key`. Returns
     `{ key, size, contentType }` (the return type was `{ key }`).
  2. **Contract**: `presignUpload` becomes optional (additive for implementers); `storage.presignUpload({
     folder, contentType, maxSize, expiresIn })` picks the key and returns `{ key, url, fields? }`.
     `maxSize` is passed on but a presigned S3 `PUT` cannot enforce it: documented, the confirm route
     checks with `storage.get`.
  3. **Local provider** (default when no `Storage` plugin): `STORAGE_DIR` (default `./storage`), files
     under `files/`, `{ contentType, private }` under `meta/<key>.json`. Keys are validated against a
     strict pattern and resolved paths must stay inside the directory. Private links are
     `/_storage/<key>?expires=<unix>&sig=<hmac-sha256 of GET:key:expires>` compared in constant time; a
     public file's link is plain. The signing secret is `STORAGE_SECRET`, else `ENCRYPTION_KEY`; with
     neither, a random per-process one outside production, and an error in production. Links are
     relative to the app (the client adds the origin).
  4. **Route** `GET /_storage/*` is added by `createApp` (in `src/elysia/storage-route.ts`), hidden from
     OpenAPI, and answers 404 when a storage plugin is installed. 403 for a missing, wrong or expired
     signature; `X-Content-Type-Options: nosniff`; HTML, XML and SVG are sent as `attachment`; private
     files `Cache-Control: private, no-store`.
  5. **`@temenos/s3`**: env `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (secret); options `bucket`,
     `region`, `endpoint`, `virtualHostedStyle`, `publicRead` (ACL `public-read` for `private: false`,
     off by default as many services refuse ACLs). `get` returns `null` for a missing key.
  6. **Tests** run the S3 plugin against an in-memory HTTP server that stores objects and ignores
     signatures, so the wiring (paths, headers, ACL, presign parameters) is tested but real AWS/R2/MinIO
     behaviour is not. A run against MinIO is deferred.
  7. `testApp` keeps its in-memory fake storage (`t.storage.files`), so tests do not touch the disk.
- Known limits: the local provider needs shared disk across instances; SVG is detected but only
  allowed if listed in `allow`; no range requests on `/_storage`; a presigned upload cannot limit size.

## ADR-052: Files table, orphan cleanup, `pii` encryption, metadata stripping, scan hook (Phase 4)

- Date: 2026-12-11
- Status: accepted. New public API, all chosen by the owner: `filesTable()` with auto-confirm on
  commit; `put({ pii })` encrypting bytes; an own lossless stripper (opt-in); `createApp({ storage:
  { scan } })`. Also new: `storage.keep(key)`, `put({ owner, pii, stripMetadata })`, types `ScanInfo`,
  `StorageOptions`, `FileRecord`, `FilesStore`.
- Decisions:
  1. **Files table.** `DatabaseProvider.files?: FilesStore` (`record`, `confirm`, `remove`, `pending`);
     `@temenos/drizzle` implements it on `filesTable(name = 'files')` (key pk, size bigint, content_type,
     private, pii, owner_type/owner_id, created_at, confirmed_at; owner and partial pending indexes).
  2. **Pending, then kept.** `put` writes a *pending* row *outside* the caller's transaction
     (`withContextOverride({ tx: null })`; in `testApp` rollback mode the test transaction is kept so
     tests leave nothing), then stores the object, then registers `onCommit(confirm)`. `transaction()` now
     also scopes a `commit` hook list on the context (same mark/truncate rules as the event outbox:
     a rolled-back savepoint drops its hooks) and runs it after the outermost commit; a failing hook is
     logged. Outside a transaction `storage.keep(key)` confirms. A rolled-back transaction therefore
     leaves a pending row, which is exactly what lets the cleanup find the orphaned object.
  3. **Cleanup** is the hourly cron `files-cleanup` (minute 17), contributed by `drizzle()` only when
     `files` is given (`definePlugin({ jobs })` is built per call), run once across instances (ADR-048).
     It deletes pending rows older than 24 h through `storage.delete` (object and row), 200 at a time.
  4. **`pii: true`**: after the type, size and scan checks the bytes are sealed
     (`TMNE` · key id · iv · tag · AES-256-GCM of `[type length][type][data]`, `crypto/bytes.ts`, keys from
     `crypto/keys.ts` shared with `temenos/crypto`), stored with the marker type
     `application/x-temenos-encrypted`, key extension `.enc`, always private. `storage.get` opens
     any object with that marker, so the original type comes back and key rotation works through
     `ENCRYPTION_KEYS_PREVIOUS`. `signedUrl` refuses `.enc` keys (a link would serve ciphertext).
  5. **`stripMetadata`**: JPEG drops APP1 (EXIF, XMP), APP13 and COM and keeps APP0/ICC and the scan
     byte for byte; PNG drops `eXIf`, `tEXt`, `iTXt`, `zTXt`, `tIME`; WebP drops `EXIF` and `XMP `,
     clears the VP8X flags and fixes the RIFF size. A file that does not parse is stored unchanged.
     The orientation flag goes with EXIF: documented.
  6. **Scan hook** runs after checks and stripping, before encryption, with a `Blob` and
     `{ contentType, size }`. `false` or a throw gives `422 FILE_REJECTED` with a generic message; the
     reason is logged at `warn`. Nothing is stored (the pending row is written after the scan).
  7. `put` returns the stored size (after stripping).
- Known limits: the pending row and the object are not atomic (a crash between them leaves one or the
  other: a row with no object is cleaned up, an object with no row is not); there is no
  cleanup without a files table; no scan of presigned direct uploads (the confirm route must check);
  EXIF orientation is not applied before stripping.

## ADR-053: Cache service, memory provider, `@temenos/redis` (Phase 4)

- Date: 2026-12-11
- Status: accepted. Public API chosen by the owner: `cache.increment` and `cache.wrap`; scope
  "cache + shared rate limit + replay store"; failure defaults from DESIGN §14. Also new:
  `memoryCache()` (and `MemoryCacheOptions`), needed so `@temenos/redis` can fall back to memory.
- Decisions:
  1. **Contract.** `CacheProvider.increment?(key, { ttl })` is an optional method (DESIGN §14: later
     additions are optional): atomic, returns the new count, sets the lifetime on the first hit only.
  2. **`cache` is an object, not a `serviceProxy`.** `serviceProxy` is removed (nothing else used it).
     With no provider it uses a per-app memory cache (a WeakMap on the registry, like the local
     storage provider), so `cache.*` works in development with no plugin. `memoryCache()` is bounded
     (10 000 entries; expired first, then oldest) and evicts on read and write, with no timer.
  3. **Failure behaviour.** `get`, `set`, `delete` and `wrap`'s read and write log at `warn` and act
     as a miss or no-op; `wrap` still computes and a throw from `compute` is the caller's. `increment`
     throws: a made-up count is wrong, and its callers (rate limit, replay) decide what to do.
     `wrap` is not single-flight (two callers may both compute) and does not store `undefined`.
  4. **Rate limit.** With a Cache provider that has `increment` installed (a plugin or the test
     fake, not the memory fallback), the limiter counts through it: key `temenos:rl:<key>:<window>`,
     window = `floor(now / windowMs)`, so every instance agrees on the window and `resetAt` without
     reading the TTL back. A failing store logs and allows the request. Otherwise the existing
     per-process memory store runs, unchanged.
  5. **Webhook replay.** `WebhookGuard.check(headers, body, shared?)` may return a promise. With a
     shared counter the delivery key `temenos:webhook:<provider>:<key>` is incremented with the
     tolerance as ttl; a count above one is `WEBHOOK_REPLAYED`. `release` deletes it (a handler that
     failed lets the provider's retry through). If the counter fails the guard falls back to its own
     memory for that call. The signature is always verified first.
  6. **`@temenos/redis`** (Bun's `RedisClient`, no dependency): JSON values; `SET ... PX` for ttl;
     `increment` is one Lua `EVAL` (`INCR`, then `EXPIRE` on the first hit or a key with no expiry);
     options `url` (default `REDIS_URL`), `optional`, `prefix`, `timeout` (default 1000 ms, applied to
     each command and, times five, to the first connection). `enableOfflineQueue: false`, so commands fail
     at once while Redis is away instead of queueing. `optional: true` turns a failed first connection
     into a warning and an in-memory cache for the life of the process; it does not retry later.
  7. **Tests.** `fakeCache` gets `increment`, so a `testApp` counts rate limits in it. The plugin is
     tested against the real Redis container (`TEST_REDIS_URL`, default `localhost:6379`), including
     rate limit and replay across two live app instances.
- Not done (own tasks): Redis locks and event pub/sub (Postgres advisory locks and in-process events
  stay); `optional` does not reconnect after the first failure; a Redis that goes away later is
  reconnected by Bun's client, with the failures above while it is down; fixed windows can allow up
  to twice the budget across a window edge (same as the memory store).

## ADR-054: Contract test suites, `temenos/testing/contracts` (Phase 4)

- Date: 2026-12-11
- Status: accepted. New public subpath chosen by the owner (one function per contract; Cache, Mail,
  Sms, Storage and Queue now). New exports: `cacheContract`, `mailContract`, `smsContract`,
  `storageContract`, `queueContract`, `startProvider` and the types `ContractHarness`,
  `ContractSetup`, `SendHarness`, `QueueHarness`.
- Decisions:
  1. **Shape.** `xContract(name, setup)` registers a `describe` of `bun:test` tests; `setup` returns
     `{ provider, stop? }` and runs once per suite. The module imports `bun:test`, so it is for test
     files only (it is a separate entry, not part of `temenos/testing`).
  2. **`startProvider(plugin, Contract)`** builds a silent app with the plugin, makes one request so the
     plugins start, and returns the provider read inside that request plus a `stop` that runs the
     app's shutdown. Providers only exist inside an app, so every plugin test needs this.
  3. **Failure injection** is the provider test's job: `failNext()` (mail, sms) flips its mocked
     transport to a 500. Without it the failure test is skipped, not passed silently by assertion.
  4. **Optional behaviour is feature-gated by the provider, not the suite.** `increment` and
     `presignUpload` are tested only when the provider has them; the queue suite's `delay` and `retry`
     tests are skipped by `features` (the test fake runs jobs on demand and neither waits nor retries).
  5. **What the suites assert** is what apps rely on, and nothing about a vendor: JSON round trips,
     missing key is `undefined`/`null`, ttl in seconds, counters atomic and not extended after the first
     hit; mail/sms accept the documented fields and throw on failure; storage returns the same bytes
     and type, honours `folder`, `key`, `private`, deletes idempotently and links contain the key;
     queue runs payloads (objects and scalars), honours `delay`, `cancel(key)` and `retry`.
  6. **Run by:** `memoryCache()`, the cache/mail/sms/storage/queue fakes, local storage, `@temenos/redis`
     (real Redis), `@temenos/resend` and `@temenos/msg91` (mocked `fetch`), `@temenos/s3` (in-memory S3
     server), `@temenos/pg-boss` (real Postgres). BullMQ and Sentry run theirs in their own tasks;
     Auth and Database suites come with their own providers later.
- Not covered: `Queue.schedule` (needs a clock); Mail/Sms assert acceptance, not what the vendor was
  sent (that stays in each plugin's own tests).

## ADR-055: `@temenos/bullmq` and `@temenos/sentry` (Phase 4)

- Date: 2026-12-11
- Status: accepted. Chosen by the owner: `@sentry/bun` as a dependency; BullMQ with its own connection
  from a URL; a job `key` is the BullMQ job id. New public API: two plugins and `errorTrackerContract`
  in `temenos/testing/contracts` (announced in ADR-054).
- Decisions:
  1. **BullMQ.** One BullMQ `Queue` per job name and one `Worker` per `process()` in each instance, all
     on one `ioredis` connection (`maxRetriesPerRequest: null`; `lazyConnect`, connected in `onStart`).
     Options `url` (default `REDIS_URL`), `prefix` (default `bull`), `concurrency` (default 5). Payloads
     are stored as `{ payload }`. `retry` maps to `attempts` and `backoff { type, delay in ms }`;
     `at`/`delay` to BullMQ `delay`; `schedule` to `upsertJobScheduler('cron:<job>')`. Finished jobs are
     removed (so a key can be reused), the last 1000 failed ones are kept.
  2. **Key.** `jobId = 'k-' + key` (ids may not be integers or contain `:`; `%` and `:` are escaped). A
     second `add` with a live key is ignored by BullMQ: deduplication, documented. `cancel(key)` removes
     the job from every queue this process knows unless it is running. This differs from pg-boss, where a
     key's jobs are all cancelled and a repeat is not ignored.
  3. **Sentry.** `provides: ErrorTracker`. Context keys map to: `requestId` → tag `request_id`,
     `status`, `job`, `event` → tags, `userId` → Sentry user `{ id }`, anything else → extras. Only 5xx
     and failures the framework already reports reach it. Options `dsn` (`SENTRY_DSN`, a secret
     env), `environment`, `release` (`SENTRY_RELEASE`), `sampleRate`. No tracing. `onStop` flushes
     (2 s). If a Sentry client already exists (the app called `Sentry.init`), the plugin does not
     initialise again, which is also how tests give it a capturing transport.
  4. **`errorTrackerContract`**: `capture` returns nothing at once and never throws for Errors,
     non-Errors, no context, causes and odd context values.
- Not done: the Sentry integrations Bun enables by default are left as the SDK ships them (not audited
  for what they attach); no OpenTelemetry (DESIGN §17, later); BullMQ `schedule` is covered by the
  framework's cron tests with fakes only, not run against a real clock; Redis Cluster is not tested.

## ADR-056: `/health`, `/ready`, `/metrics` and `createApp({ ops })` (Phase 5)

- Date: 2026-12-11
- Status: accepted. Public API chosen by the owner: `createApp({ ops: { health, ready, metrics } })`;
  metrics scope "HTTP + process"; `/ready` answers 503 when a plugin check fails. Also new: types
  `OperationsOptions` and `OpsRouteOptions`, and a plugin's `health(ctx)` now receives the `setup` context.
- Decisions:
  1. **Config.** Each of the three is `false | { path?, token? }` (`metrics` also `true`). `health` and
     `ready` are on at `/health` and `/ready`; `metrics` is off, at `/metrics`. A token is a bearer
     token compared in constant time (sha256 digests); a short one (under 8 characters) or a duplicate
     path is a `TemenosConfigError`. `metrics` takes its token from `METRICS_TOKEN` when none is given;
     with metrics on and no token in production the app logs a warning at startup (it does not refuse
     to start).
  2. **The routes** are plain Elysia routes on the app with `detail: { hide: true, 'x-rate-limit': false }`:
     no login (raw routes are open), no CSRF (GET), outside the global rate limit, out of OpenAPI.
  3. **`/ready`** runs `checkHealth(registry)` (every started plugin's `health`), 503 listing the
     failing plugins; the failure text is included only outside production. After shutdown began
     (`registry.stopping`) it answers `503 { status: 'stopping' }`. Plugins start on the first request, so
     the first `/ready` call also starts them.
  4. **Plugin `health(ctx)`.** The check now gets the plugin context (additive; a check with no
     parameter still works), so it can reach what `setup` made. Added to `@temenos/redis` (`PING`, 2 s;
     not checked when running on the in-memory fallback), `@temenos/pg-boss` (`select 1` through
     its db) and `@temenos/bullmq` (`PING`). `drizzle()` already had one.
  5. **Metrics** are in-process (`elysia/metrics.ts`), Prometheus text 0.0.4: `http_requests_total`,
     `http_request_errors_total`, `http_request_duration_seconds` (11 buckets, 5 ms to 10 s),
     `http_requests_in_flight`, and four `process_*` figures. The label is the route pattern, or
     `unmatched`; at most 1000 series per metric, then `route="other"`. The ops routes are not counted.
     Recorded from `onRequest` and `onAfterResponse`, which Elysia runs just after the response is sent.
  6. **Not in this task:** database pool and queue depth (needs an optional `metrics()` on the Database
     and Queue contracts; own task), event-loop lag, per-user labels, `Accept` negotiation (OpenMetrics).
- Known limits: counters reset on restart and are per instance (Prometheus sums them); a request that
  never reaches `afterResponse` (a crash) leaves `http_requests_in_flight` one too high until restart.

## ADR-057: Redaction finalized (Phase 5)

- Date: 2026-12-11
- Status: accepted. No public API change. Builds on ADR-007 and the logger in ADR-016
  (redaction of logs); this closes the gaps found in an audit of what leaves the process.
- Audit (what could leak, and what was done):
  1. **Key names** were matched by one regex on the exact spelling. Now compared lower-cased with `-`
     and `_` removed against a fixed set (password, passwd, secret, clientSecret, privateKey, token,
     accessToken, refreshToken, idToken, authToken, sessionToken, csrf/xsrf tokens, authorization,
     proxy-authorization, cookie, set-cookie, apiKey, x-api-key). Whole names only: `tokens` and
     `secretary` are not hidden. Request headers are never logged by the framework; if a handler logs
     them as an object the credentials are hidden.
  2. **Error tracker input** was the raw error, so a secret or row value in a message or stack reached
     Sentry. `sanitizeError()` now copies the error (class, name and own string fields kept) with
     secret env values and database row values removed from message, stack and the cause chain (5
     deep); the original is untouched. Used for 5xx, failed jobs and failed event listeners. Context
     is unchanged (ids only).
  3. **Postgres messages** carry row values (`Key (col)=(value)`, `Failing row contains (...)`): the
     scrub step that removes secret env values from every logged string now also blanks these.
  4. **Request line path** now has the value of a route parameter replaced when the parameter name is
     hidden (built-in names, schema fields flagged `pii`/`secret`, `logger.redact` entries), so
     `/reset/:token` does not log the token. The route pattern is logged as before; the query string
     never is.
- Known limits: the 408 (timeout) line is written before the route is known, so it logs the raw path;
  a PII value in a free-text message (a name inside an exception message) is not found, since only
  known secrets and Postgres row values are; Zod `pii` is still not walked (ADR-008); values of
  `pii` fields are not scrubbed out of error messages (only their keys are hidden in logged objects).

## ADR-058: Idempotency keys (Phase 5)

- Date: 2026-12-11
- Status: accepted. Behaviour chosen by the owner: POST honours the header by default with
  `idempotent: false` to opt out; replay, 422 on a different body, 409 while running; state in the
  `Cache` provider, a failing cache lets the request run. The `idempotent` route option is DESIGN §7's.
- Decisions:
  1. **Eligibility.** Only when the `Idempotency-Key` header is present. A route's mark
     (`detail['x-idempotent']`) decides; unmarked means POST only. A webhook route is never eligible.
     The key must match `[\x21-\x7e]{1,255}`, else `400 INVALID_IDEMPOTENCY_KEY`.
  2. **Scope.** `sha256(userId | 'anonymous', method + route pattern, key)`; the body is
     `sha256(JSON.stringify(parsed body))`, so a different body, also with reordered keys, is a mismatch.
  3. **Flow** (global hooks in `elysia/idempotency.ts`, registered by `createApp`). `onBeforeHandle`
     (after validation and login, so a refused request keeps its key): read `done:<scope>` (replay or
     422); else `cache.increment('claim:<scope>', ttl 10 min)`: 1 owns the key, more is `409`.
     `mapResponse` (after the status default is applied) only records the outcome, and `onAfterResponse`
     acts on it once the answer is sent: a 2xx plain answer is stored as `{ hash, status, body }` for
     24 h (at most 256 KB of JSON). Anything else, and `onError`, deletes the claim, so the retry runs.
     A `Response` answer is not stored (its key is freed). A `mapResponse` hook cannot do the store
     itself: whatever it returns (a promise too) replaces the response.
  4. **Atomicity** comes from `Cache.increment` (ADR-053): a provider without it cannot claim a key,
     so the request runs without protection. Cache errors are logged at `warn` and the request runs.
  5. **Elysia constraint.** Elysia reads each hook's source to decide what to parse for a route. A
     global hook that names `body`, or takes the whole context as a parameter, or an `onParse` hook,
     makes every route parse its body, so a mounted handler (Better Auth) or a webhook finds it already
     consumed. The hook therefore names only `request`, `route` and `set`, and reaches the parsed body
     (when the route parsed one) through `arguments[0]` and a computed property name. A route that never
     parses its body hashes as empty, so a different body under one key is not detected there.
  6. **Replay** returns the stored body and status with `Idempotent-Replayed: true`. Headers other than
     that are not replayed (a handler's own headers, cookies).
- Known limits: the answer is stored just after it is sent, so a retry in that instant gets 409; with the memory cache each instance has its own keys; a POST that set status `200`
  itself replays as `201` (the status default applies again); handler headers are not replayed;
  the owner's claim is not extended for requests over 10 minutes; the body comparison uses parsed JSON
  (a multipart body is hashed as the parsed object, files by their metadata only).

## ADR-059: `http` client and `circuitBreaker` (Phase 5)

- Date: 2026-12-11
- Status: accepted. New public API chosen by the owner: `http` returns a response object and throws on
  non-2xx; safe methods retry by default, POST/PATCH only with an idempotency key; `circuitBreaker` wraps a
  function with per-process memory state. New exports: `http`, `HttpError`, `circuitBreaker`,
  `CircuitOpenError` and the types `HttpOptions`, `HttpClientOptions`, `HttpResponse`, `HttpRetry`,
  `HttpErrorReason`, `CircuitBreaker`, `CircuitBreakerOptions`.
- Decisions:
  1. **Shape.** `http.get|post|put|patch|delete|head(url, options)` and `http.create(defaults)` (adds
     `baseUrl`). The body is read once into memory (`json()`, `text()`, `bytes()`, all synchronous after
     the await); there is no streaming or size cap yet. Built on the global `fetch`, looked up at call time
     so tests can replace it. Redirects are followed.
  2. **Errors.** One class, `HttpError`, with `reason: 'status' | 'timeout' | 'network'`, the upstream
     `status`, `headers`, `body` (first 4 KB), `method` and `url` without its query string. It is a plain
     `Error` (an unhandled one is a 500 and is reported), not an `HttpException`: the upstream status is
     not the status to give our client.
  3. **Retries.** 3 tries; wait `200ms * 2^n` (cap 5 s) with jitter between 50% and 100%, a `Retry-After`
     (seconds or date) raises the wait up to the cap. On network failure, timeout, 408, 429, 502, 503, 504.
     GET, HEAD, PUT, DELETE, OPTIONS by default; POST and PATCH only with `idempotencyKey` (also sent as
     the `Idempotency-Key` header, ADR-058) or an explicit `retry` object. Timeout `10s` per try
     (`AbortSignal.timeout`). Each retry is logged at `warn`.
  4. **Request id.** `x-request-id` is set from the current request context unless the caller set one.
     No other header (authorization, cookies) is forwarded.
  5. **Circuit breaker.** `circuitBreaker(fn, { name, failures = 5, within = '30s', resetAfter = '15s',
     isFailure })`: closed, open, half-open with a single trial call (others get `CircuitOpenError`). Failures
     are timestamps inside `within`; a trial failure or `failures` in the window opens it. Default
     `isFailure` ignores an `HttpError` with a 4xx status other than 429. State changes log at `warn`.
     `CircuitOpenError` extends `ServiceUnavailableException` (503, `CIRCUIT_OPEN`, `retryAfter`).
     The state is per process, as chosen. `http` takes the breaker through the `breaker` option (its
     internal `guard`), so a call with its retries counts as one.
- Not done: no per-host default breaker; no response streaming or size limit; no `signal` option for
  cancelling a call; cookies and proxies are not handled; the breaker is not shared across instances.

## ADR-060: Graceful shutdown verified under load (Phase 5)

- Status: accepted. No code or API change; the existing `shutdown()` is proven under load.
- Test: `test/shutdown-load.test.ts` starts a real process (`test/fixtures/shutdown-load/main.ts`), keeps
  60 clients posting continuously (20 to 200 ms of work each), sends SIGTERM after 600 ms and checks:
  1. every request the server began also ended, and its client got the answer;
  2. every other request failed at the connection, never with an error status;
  3. the plugin stopped only after the last request ended (no work open), then the app hook ran;
  4. the process exited 0. Repeated 6 times without a failure.
- Consequence for operators: a balancer should stop routing on `/ready` 503 before SIGTERM; a request
  sent in the instant of shutdown is refused at the connection and is safe to retry.
- Not done: no test with a database transaction or a job in flight (covered per feature in the
  events/jobs tests); no test of the 30 s limit under load (covered by `shutdown.test.ts` with a short limit).

## ADR-061: CLI skeleton (Phase 6)

- Status: accepted. New public API chosen by the owner: `temenos/cli` exports `defineProjectConfig` and the
  type `ProjectConfig` (both already named in DESIGN §3); `package.json` gets `bin: { tmn, temenos }`.
- Decisions:
  1. **Runner.** No CLI library: `node:util` `parseArgs` plus a small runner (`src/cli/runner.ts`). A command
     is `{ name, summary, usage?, flags?, run(ctx) }`; `commands.ts` lists them, each Phase 6 task adds its own.
     The global flags are `--json`, `-y/--yes`, `--cwd`, `-h/--help`, `-v/--version`. A command's own flags are
     checked strictly (an unknown flag is exit 2).
  2. **Output.** Text for people goes to stdout through `ctx.print` (silent with `--json`), progress and warnings
     to stderr through `ctx.log`. With `--json`, stdout holds exactly one line: `{ ok: true, data }` (the value
     `run` returns, `null` for none) or `{ ok: false, error: { code, message } }`. Exit codes: 0 done, 1 failed,
     2 wrong usage. An unexpected error is `INTERNAL` with its message and no stack.
  3. **Prompts.** `ctx.interactive` is true only on a terminal (stdin and stdout) with neither `--json` nor
     `--yes`. A command must take every answer as a flag; prompts are an extra. No prompt library chosen yet
     (decide with `tmn new`).
  4. **Config.** `temenos.config.ts` is found in the folder or above it and loaded by Bun's `import`. Settings:
     `app` (`./src/app.ts`), `srcDir` (`./src`), `validation` (`'typebox' | 'zod'`, default typebox); paths are
     relative to the file. Unknown keys, wrong types and a missing default export are `CONFIG_INVALID` naming the
     file. Without a file the defaults apply to `--cwd`, and a command that needs a project asks `ctx.project()`,
     which throws `NO_PROJECT`. The config is loaded for every command except `--help` and `--version`.
  5. **Packaging.** `dist/cli/bin.js` (shebang `#!/usr/bin/env bun`) is a build entry next to `dist/cli/index.js`
     (`temenos/cli`). `pack-smoke` imports `temenos/cli`.
- Not done: no commands yet (the list is empty, so `tmn --help` says "none yet"); no `brand` setting (ADR-001, later);
  no shell completion; no colour (colour came with ADR-104); the `temenos` bin is the same file as `tmn`.

## ADR-062: `tmn new` (Phase 6)

- Status: accepted. No new public exports. Choices by the owner: own prompts on `node:readline`; templates are real
  files with `{{placeholders}}`; no sample module, a passing smoke test; no install by default.
- Decisions:
  1. **Questions** (flag, default first): `--database postgres|none`, `--auth better-auth|jwt|none`,
     `--queue pg-boss|bullmq|none`, `--cache none|redis`, `--mail none|resend`, `--validation typebox|zod`,
     `--docs|--no-docs`. Not on a terminal, or with `--yes`/`--json`, every unanswered question takes its default;
     on a terminal each is asked in that order. `better-auth` and `pg-boss` need a database: not offered without one,
     an error when asked for with `--database none`, and their default becomes `none` then. Prompts are numbered lists
     (number, name or Enter), written to stderr (`src/cli/prompts.ts`); the input ending means the defaults.
  2. **Templates** live in `packages/temenos/templates/new/` (shipped, `files` in package.json): `base/`, `database/`,
     `auth-better-auth/`, `auth-jwt/`. A file is filled by `renderTemplate`: lines `// @if key=value` / `@else` / `@end`
     (also `#` comments) keep or drop blocks, `{{name}}` is replaced, and an unknown condition or name is an error.
     `_gitignore` and `_env.example` are renamed on write (npm drops `.gitignore` from packages). `package.json` is built
     in code (it needs sorted, computed dependencies). Biome ignores `templates/` (its import sorting moved the markers).
  3. **Contents.** `src/main.ts`, `app.ts` (plugins in order, then modules), `config/env.ts`, `temenos.config.ts`,
     `tsconfig.json`, `.env.example`, `.gitignore`, `README.md`, `test/app.test.ts` (boots the app with `testApp`, checks
     `/health`); with a database `src/database/db.ts`, `schema.ts`, `migrations/`; Better Auth adds `src/auth/auth.ts`
     (Drizzle adapter) and `schema.ts` (its four tables); JWT adds `src/auth/user.ts`. `src/modules/` is empty.
     Dependencies use `^0` for `temenos` and `@temenos/*` (all 0.x match until 1.0), `elysia ^1.4`, `drizzle-orm ^0.45`,
     `better-auth ^1.7`, `zod ^4`, `@sinclair/typebox ^0.34`.
  4. **Name and folder.** The argument is a folder; the app name is its last part (`^[a-z][a-z0-9-]*$`; `plugin` is reserved
     for the later `tmn new plugin`). A folder with files in it is `DIRECTORY_NOT_EMPTY`. `git init` unless `--no-git` or
     already inside a work tree; `bun install` only with `--install`. First-run output: what was created and the next steps
     (`cd`, `bun install`, `cp .env.example .env`, `bun run dev`); `--json` returns `{ name, dir, answers, files, git,
     installed, nextSteps }`.
  5. **Proof.** `test/cli-new.test.ts` generates three apps (defaults, no database, everything else), points their
     `tsconfig` paths at this repository's sources, type-checks them with `tsc` and runs their own `bun test` (against the
     test Postgres; skipped when it is down). A check against Better Auth's `getAuthTables` keeps the generated tables in
     step with it. `pack-smoke` runs the packed `tmn new`.
  6. New dev dependency of `temenos`: `better-auth` (only for that test and the type-check of generated apps).
- Verified: Better Auth 1.7.30 `drizzleAdapter(db, { provider: 'pg', schema })` and its table fields (compared by a test);
  `testApp`, `createApp({ docs })`, plugin options read from the plugin READMEs and compiled by the generated-app test.
- Not done: no `drizzle.config.ts` or `drizzle-kit` (the `tmn db` task verifies drizzle-kit's API and adds them); the
  Better Auth tables are not migrated for the user; the generated app is not run against a live Postgres with a real
  sign-up; the AI kit (`AGENTS.md`, skills) is not written into the app yet (Phase 7, `--no-ai` then); no `tmn new plugin`;
  no timezone question; no arrow-key menus.

## ADR-063: `tmn gen` (Phase 6)

- Status: accepted. No new public exports. Choices by the owner: a real parser (`oxc-parser`, latest 0.162.0) for
  `app.ts` edits; a guard is a plain function used as `beforeHandle`; jobs and events are registered by the module,
  not by `app.ts`.
- Decisions:
  1. **One command, kinds as the first argument:** `tmn gen module|resource <name>`, `tmn gen job|event <name> --module <m>`,
     `tmn gen error <CODE> --module <m> [--status] [--message]`, `tmn gen guard <name>`. Names are used as given
     (`loans` → `loansRoutes`, prefix `/loans`, `Loans` tag); no pluralising. Module and job names are kebab-case, event
     names `a.b`, error codes UPPER_SNAKE.
  2. **Edits on the syntax tree** (`src/cli/gen/ast.ts`): `addUse` (end of the `const x = createApp(...)...` chain, same
     indent, idempotent), `addImport` (merges names into an existing value import of that module or adds a line after the
     last import; keeps the file's semicolon style), `addObjectEntry` (an `errors({ ... })` entry, trailing comma kept).
     Anything else (no such constant, chain built in steps, `as` on it, syntax error, one-line object) is `CANNOT_EDIT` with
     the line to add by hand. All edits and files are worked out first and written only when none refused.
  3. **Where things go.** module/resource: four files + `.use(<name>Routes)` and an import in `app.ts`; resource also
     `export * from` its schema in `src/database/schema.ts` (`NO_DATABASE` when that file is missing). job: appended to
     `<m>.service.ts`, and `.use(job)` added to the module's `<m>Routes` chain in `<m>.routes.ts`. event: appended to
     `<m>.schema.ts`. error: `<Module>Error = errors({ ... })` in the schema file, created on first use (with a note to add
     `errors: <Module>Error` to the routes options; not edited for the user). guard: `src/common/guards/<name>.ts` + test.
     The routes file therefore holds `.use(job)`: ADR-009 allows `.use()` anywhere.
  4. **Templates** are real files in `templates/gen/` (`module/`, `resource/`, `snippets/`, `guard/`), filled by the same
     `renderTemplate` as `tmn new`; test templates are `*.test.template.ts`. They will be what `tmn eject templates` copies.
  5. **Proof.** `test/cli-gen.test.ts`: unit tests of the edits (including non-ASCII text and refusals), the command on a
     new app, and three generated apps (no database; default with a resource; database without auth) that are type-checked
     with `tsc` and whose own tests are run. `pack-smoke` runs the packed `tmn gen module`.
  6. New runtime dependency of `temenos`: `oxc-parser` (reason: TypeScript 7 has no JS API; the alternative of matching text
     was rejected by the owner). Test helpers moved to `test/helpers/scaffold.ts`.
- Not done: no `--dry-run`; no `gen listener`/`cron` (an event is declared, `on()` is written by hand); `routes(..., { errors })`
  is not edited; no plural handling; resource tests are a login check only (no database rows) until the app has tables;
  `gen` does not install anything.

## ADR-064: `tmn add` and `tmn remove` (Phase 6)

- Status: accepted. No new public exports. Choices by the owner: a built-in catalogue of the official plugins; preview
  first, applied on a yes or `--yes`; `package.json` edited like `tmn new` does, then `bun install` unless `--no-install`.
- Decisions:
  1. **Catalogue** (`src/cli/plugins.ts`): `drizzle`, `better-auth`, `jwt`, `pg-boss`, `bullmq`, `redis`, `resend`, `msg91`,
     `s3`, `sentry`, each with package, provided contract, the `.use(...)` expression, imports, dependencies, env variables
     (those the app declares in `src/config/env.ts`, and those the plugin reads itself), template folders, what it adds
     (routes, tables, events) and what it needs. Anything else is `UNKNOWN_PLUGIN`: how a community plugin describes itself
     is for `tmn plugin check` / `tmn new plugin`. DESIGN §19's "shows routes/tables/env/events before installing" is met
     for official plugins by this table, kept in step with the plugins by their wiring tests.
  2. **Flow.** The plan (every file's new content) is computed first and shown: provided contract, routes, tables, env, and
     one line per changed file. On a terminal: `y/n` (default no). Without a terminal, or `--json`: nothing is applied
     unless `--yes`; the answer is `{ action, plugin, package, provides, changes, notes, applied, installed }`.
  3. **Edits** (syntax tree, ADR-063's functions, extended with `removeUse`, `removeImport`, `removeObjectEntry`, `hasUse`
     and positions): import + `.use()` in `app.ts`; entries in `defineEnv({ ... })`; lines in `.env.example` (never `.env`);
     dependencies sorted. Order: `sentry` first, `drizzle` before every other plugin and the modules, the rest before the
     first module. `drizzle`, `better-auth` and `jwt` also write their files from `templates/new` (`db.ts`, `schema.ts`,
     `auth/`) where none exists, and `better-auth` exports its tables from `src/database/schema.ts`.
  4. **Refusals** (nothing written): `NEEDS_PLUGIN` (`pg-boss` and `better-auth` need `drizzle`), `CONFLICT` (one provider per
     contract), `ALREADY_ADDED`, `NOT_ADDED`, `NO_ENV`/`NO_DATABASE`/`NO_PACKAGE`, `CANNOT_EDIT`. `remove` also refuses
     (`IN_USE`) while another plugin needs it or code in `src/` imports the package (real imports only, comments ignored;
     `--force` skips the second).
  5. **Remove** gives back the original: for each plugin without needs, add then remove restores `package.json`, `app.ts`,
     `env.ts` and `.env.example` byte for byte (tested). It keeps the `config/env` import (a new app always has it), env
     entries and packages another plugin still needs, and files a user may have edited, and lists them.
  6. **Proof.** `test/cli-add.test.ts` (27 tests): previews, terminal prompts, ordering, conflicts, round trips, refusals, and an
     app grown with eight plugins plus a module that type-checks with `tsc`. `pack-smoke` runs the packed `tmn add redis`.
- Not done: no community plugins; no plugin skills copied (Phase 7); `msg91` is added with no template names and `s3` with only
  `bucket`, so the user fills those in; a plugin added by hand with a different call shape (a `.use(redis(opts))` the user
  rewrote) is still found by its function name, but its options are not touched; `remove` does not delete created files.

## ADR-065: `tmn dev`, `build`, `start`, `test` (Phase 6)

- Status: accepted. Owner-approved API change: one new optional `temenos.config.ts` setting, `entry` (default `./src/main.ts`),
  in `ProjectConfig` (`defineProjectConfig`). No new exports.
- Decisions:
  1. **dev** = `bun --watch <entry>` with `NODE_ENV=development` (unless set). **start** = `NODE_ENV=production` (unless set) and
     `bun dist/<entry name>.js` when the bundle exists, else `bun <entry>` with a note on stderr. **build** =
     `bun build <entry> --target bun --packages external --outdir dist`: packages stay external (the same way the framework's
     own build treats them), so a deploy installs production dependencies. `start` does not rebuild and does not check that the
     bundle is current. **test** = `bun test` with the remaining words as arguments; Bun's own flags go after `--`.
  2. **Signals.** `dev` and `start` forward SIGINT and SIGTERM to the child and wait for it, so the app's graceful shutdown (ADR on
     shutdown) runs; the command's exit code is the app's (non-zero is `COMMAND_FAILED`). `--json` is refused for them
     (`USAGE`): they run until stopped. For `build` and `test`, `--json` collects the child's output (last 4000 characters) and
     stdout holds only the JSON answer.
  3. **Binary.** `tmn build --binary` = `bun build <entry> --compile --outfile dist/<package name>`; `--outfile` and `--target`
     (Bun's `bun-<os>-<arch>` names) go straight to Bun, and `--target`/`--outfile` without `--binary` are `USAGE`. The binary
     carries Bun and every dependency; it reads the host's environment, not the project's `.env`.
  4. **Proof.** `test/cli-run.test.ts` (12 tests): bundle written and packages left external; entry from config; missing entry;
     `start` from the bundle and from source, SIGTERM and SIGINT exit 0 with the port closed; a failing start exits 1; `dev`
     restarts when `tmn gen module` changes `app.ts`; `test` passes files and flags and reports failures; and the binary of a
     generated app is copied-free run from another folder with a minimal `PATH`, answers `/health` 200 and exits 0 on SIGTERM
     (**the last item of the Phase 5 production checklist**).
- Not done: no `--watch` for `build`; no `.env` loading for the binary (not done by Bun's compile output unless `bunfig` says so);
  no check that `dist/` is stale; no minify/sourcemap flags; cross-compiling is only passed through, not tested on other
  platforms; `tmn new` still prints `bun run dev` rather than `tmn dev`.

## ADR-066: `tmn routes`, `doctor`, `graph`, `openapi` (Phase 6)

- Status: accepted. No change to the public API of `temenos`; these are the §21 commands. `CliError` gets an optional `details` and
  the `--json` failure object may carry it as `error.details` (additive; `{ code, message }` stays as it was).
- Decisions:
  1. **How the app is loaded.** `routes`, `openapi` and `doctor` start a separate Bun process (`dist/cli/inspect-worker.js`, a new
     build entry) in the project folder, which imports the file named by `app` and prints one marked JSON line. Reasons: `.env` is read
     the way `tmn start` reads it (Bun reads it at start-up, from the working folder); the app's own output cannot mix into the `--json`
     answer; a crash while loading is reported as `APP_FAILED` with the app's message instead of taking `tmn` down. The worker uses the
     project's `temenos` (it imports the app, which imports it), and reads routes through duck-typed Elysia methods in
     `src/elysia/inspect.ts`, the only place that touches them.
  2. **Routes.** From `getGlobalRoutes()`: access from `detail.security` and `detail['x-roles']`, inputs from the `body/query/params`
     hooks, errors from the declared `response` map plus the automatic ones (`automaticErrors`, the same function OpenAPI uses, so the
     two cannot disagree). The "source" is the OpenAPI tag (the module name for `routes()`); a route's source file is not known at
     runtime, so it is not shown. Hidden routes need `--all`. Trailing slashes are dropped in the table.
  3. **openapi.** The document is fetched from the app's own spec route (found as the hidden `GET .../json` route), so it is exactly what
     the server serves; `DOCS_DISABLED` when docs are off. No new setting.
  4. **graph and doctor's module rules are static**, read with `oxc-parser` (ADR-063): relative imports resolved to `.ts` files under
     `srcDir`. Path aliases (`tsconfig` `paths`) and dynamic `import()` are not followed. Rules checked: four files per module (exactly),
     routes files do not import `drizzle-orm`/`database/`/`db.ts`, cross-module imports only reach `*.service.ts`/`*.schema.ts`, and
     circular imports (Tarjan, `import type` ignored). Module-level loops are reported by `graph`.
  5. **doctor** also checks the installed Elysia against temenos's peer range, `@temenos/*` plugin versions against the temenos release
     (same minor), loads the app (the environment is validated by loading it) and calls `/ready` through `app.handle` (starts the
     plugins, so the database is really reached). A failing check exits 1 with `DOCTOR_FAILED`, and `--json` puts all checks in
     `error.details.checks`. `--static` skips loading and `/ready`.
- Not done: migrations check (needs `tmn db`, next task); the rule "routes() or resource() only in `*.routes.ts`" and "service object in
  `*.service.ts`" (too easy to get wrong without types); env `secret` masking report (nothing in doctor prints env values).

## ADR-067: `tmn db generate|migrate|seed|studio` (Phase 6)

- Status: accepted. No change to the public API of `temenos` or `@temenos/drizzle` (`defineSeed` already returns `{ name, run }`).
- Verified against the installed packages (drizzle-kit 0.31.11, drizzle-orm 0.45.4), not memory:
  1. **drizzle-kit has no Bun driver.** Its `migrate`, `push` and `studio` look for `pg`, `postgres`, `@vercel/postgres`,
     `@neondatabase/serverless` and so on (`checkPackage` in `bin.cjs`); `generate` reads only the schema and needs no connection.
  2. **drizzle-orm ships `drizzle-orm/bun-sql/migrator`**, which reads drizzle-kit's folder (`meta/_journal.json` and the SQL files)
     and records in the same table, `drizzle.__drizzle_migrations`.
- Decisions:
  1. **generate** and **studio** run the project's own `drizzle-kit` (`bun <node_modules>/drizzle-kit/bin.cjs`, found with
     `require.resolve('drizzle-kit/package.json')` from the project), so the project chooses the version. `tmn new` and `tmn add drizzle`
     write `drizzle.config.ts` (schema `src/database/schema.ts`, out `src/database/migrations`, URL from `DATABASE_URL`) and add
     `drizzle-kit ^0.31` as a **devDependency** (`PluginSpec` gets an optional `devDependencies`; `tmn remove` drops it again).
  2. **migrate does not use drizzle-kit.** Using it would force every app to install `pg` just to migrate, next to Bun's own client.
     `tmn db migrate` runs Drizzle's bun-sql migrator in a worker process in the project folder (the same worker as ADR-066, so `.env`
     is read), with `DATABASE_URL`. The migrations folder is fixed at `<srcDir>/database/migrations`; the config's `out` must match.
     The worker takes `drizzle-orm` from the project, not from `temenos`.
  3. **studio** needs `pg` or `postgres` in the project and says so (`MISSING_DRIVER`) instead of letting drizzle-kit fail; it is
     refused with `--json` and forwards Ctrl+C like `tmn dev`.
  4. **seed** imports `src/database/seed.ts` (`--file` to change it) in the worker and runs every export that looks like
     `{ name, run }`. A module's exports come back alphabetically, but seeds depend on each other, so the order is the order of
     `export const` in the file (read with oxc-parser); exports without a declaration there (re-exports) follow. A failing seed stops the
     run: `SEED_FAILED`, with `error.details.ran` naming the seeds that finished.
  5. **generate warns** (stderr, and `warnings` in `--json`) about risky statements in the files it just wrote: DROP TABLE/COLUMN,
     column type change, SET NOT NULL, ADD COLUMN NOT NULL with no DEFAULT, CREATE INDEX without CONCURRENTLY, RENAME. A line-based
     scan, so it can miss a statement split over lines; it never blocks. `doctor` runs the same scan over the migrations **not yet
     applied** (it asks the database, through the worker) or, with `--static`, all of them (DESIGN §11), and reports how many are
     pending.
  6. `drizzle.config.ts` joins the generated app's tsconfig `include`.
- Proof: `test/cli-db.test.ts` (11 tests): `tmn new` output, no config, `generate` writes and then writes nothing, the drop-column
  warning (also in `doctor --static`), `--custom`, and against real Postgres (a database made and dropped per test) `migrate` once and
  again, `doctor` pending then applied, seed order and idempotence, a failing seed, a missing `DATABASE_URL` and seed file, and Studio's
  missing driver.
- Not done: Drizzle Studio itself is not run in a test (it needs a driver and a browser); `drizzle-kit push`/`check`/`drop` are not
  exposed; a custom `out` folder; Drizzle v1 (`rc`) when it ships.

## ADR-068: `tmn eject <module>` and `tmn eject templates` (Phase 6)

- Status: accepted. No change to any public export. One new project convention: `templates/gen/` (below), which the design
  describes only as "customize generator templates".
- Decisions:
  1. **Eject writes code against the public API only.** The schemas are `fromTable(...)` (the row, `mode: 'insert'`, `mode: 'update'`,
     with the same `omit` lists `resource()` builds), the list is `paginate(...)` behind `listQuery`/`paginated`, and updates on a table
     with `version()` go through `updateVersioned`. Nothing generated imports an internal. The rules `resource()` applied in its
     handlers are written out as plain code: `{ owner }` becomes a `where` on the list, a check on view/update/delete and a column
     filled from `user.id` on create; a function rule is copied in place and called with `(user, row)`; roles and `public` become
     route options.
  2. **Reading the options.** From the source with oxc-parser (as ADR-063), not by running it, so what is ejected is what is written.
     Only literals are understood (strings, lists of strings, `{ owner: '...' }`, functions in place); anything else is `CANNOT_EJECT`
     before any file is changed. What the source cannot say (table name, primary key and its type, `version`, `deletedAt`) comes from
     the table itself, loaded in the worker of ADR-066/067 (`table` mode) with the project's own drizzle-orm.
  3. **Three files change, all or none:** schema (adds `<Name>Item/Create/Update`), service (helpers `live`/`load` and the five methods
     added into the existing `<name>Service` object; a key that already exists stops it), routes (the `resource(...)` call is replaced
     by `routes(...)` and its chain; routes written after it stay; the imports are fixed). `--yes` applies; otherwise a preview and
     `applied: false`, as `tmn add`.
  4. **Typing.** `paginate` returns rows typed loosely, so `list` casts to `Page<Static<typeof XItem>>`; `create` checks the returned row.
     The result type-checks in a generated app.
  5. **Proof.** `test/cli-eject.test.ts` (5 tests): in a generated app on real Postgres, one behaviour test file (owner list and view,
     create for the logged-in user whatever the body says, hidden column, filter, sort, search, versioned update, 403 for a non-owner and
     a non-admin, soft delete, a route written after `resource()`) passes before the eject and passes unchanged after it, the app
     type-checks and `doctor --static` is clean; a subset of operations writes only those; `NOT_A_RESOURCE`, `NO_MODULE` and
     `CANNOT_EJECT` change nothing.
  6. **Templates.** `tmn eject templates` copies `templates/gen/**` into the project's `templates/gen/`; `tmn gen` reads a file from there
     when it exists, else its packaged copy (per file, so one can be changed alone). Not copied: the `tmn new` templates (there is no
     project yet when they are used) or `snippets`' placeholders beyond what gen already reads.
- Not done: ejecting a table declared in another module; `access` rules held in variables; the output is not run through the user's
  formatter (long lines, import order) — the docs say to format it; `tmn eject` does not delete the `resource` import's package if no
  other module uses it.

## ADR-069: plugin authoring and plugin-contributed commands (Phase 6)

- Status: accepted. **Public API additions, approved by the owner** (answers to three questions): `temenos/cli` now also exports
  `defineCommand`, `CliError` and the types `Command`, `CommandContext`, `FlagSpec`; `definePlugin({ commands })` is typed
  `readonly Command[]` (it was `readonly unknown[]`); `PluginMeta.commands` likewise. Nothing else in `temenos` changes shape.
- Decisions:
  1. **A command is the same object as a built-in one**: `{ name, summary, usage?, flags?, run(ctx) }`, made with `defineCommand`.
     `ctx` is the built-in `CommandContext`, except `interactive` is always `false` and `ask` throws (the command runs in a worker
     process with no terminal): a plugin command takes its answers from flags.
  2. **Discovery loads the app and does not start it.** `definePlugin`'s factory stores the commands in the plugin's Elysia store
     under `temenos:commands:<plugin name>` (public Elysia `.state()`, only when the plugin has commands); the worker (ADR-066) reads
     `app.store`. `runCli` got an optional `discover(cwd)` that it calls once, only when the command name is not built in or the
     list/help is shown; `bin.ts` passes `discoverPluginCommands`. Any failure to load the app means no plugin commands, never an
     error, so a broken app does not stop `tmn doctor`.
  3. **Naming: `tmn <plugin> <command>`.** Each plugin with commands is one top-level command whose flags are the union of its
     commands' flags; built-in names win over a plugin of the same name. Running one starts the worker in `run` mode with the
     request as JSON; the command's `print`/`log` output is collected and written when it finishes (no streaming), its return value
     is the `--json` data, and `CliError` keeps its code across the process boundary (matched by name and `code`, so two copies of
     the package still work); any other throw is `COMMAND_FAILED`.
  4. **`tmn new plugin <name>`** writes `temenos-plugin-<name>/` from `templates/plugin/` (a standalone package: peer dependencies
     `temenos ^0` and `elysia ^1.4`, keyword `temenos-plugin`, `exports` to `dist/`, the four files + `src/index.ts`, one public
     route, one option, one command, two tests). `_package.json` and `plugin.*` file names are renamed on write (as ADR-062), so the
     templates folder holds no package.json. It is tested by running the generated plugin's tests, type-checking it and checking it.
  5. **`tmn plugin check [dir]`** works outside an app. Static: package.json keyword, peers (not dependencies), `exports['.']`,
     `type`, `files`, the four files. Loaded: `src/index.ts` is imported in the worker and each export that is a `definePlugin`
     function is read through `Symbol.for('temenos.plugin')`, a property `definePlugin` now sets on its factory (not typed, not API),
     so the plugin is **not called** (calling it would need its env). Errors: no plugin exported, no `temenos` range, bad or repeated
     command names, missing files. Warnings: a secret-looking env name without `secret: true`, a command without a summary, a
     `definePlugin` range different from the peer range, a package not named for the plugin.
- Not done: `testPlugin()` (DESIGN §19) does not exist; the template tests use `testApp(createApp().use(plugin()))`. Checks that need
  a build or a published tarball (`npm pack`), namespacing of tables/events/error codes (tables and events are still only stored),
  and streaming output from plugin commands. Plugin commands cannot be run before the app file can be loaded.

## ADR-070: `tmn upgrade [--codemods]` (Phase 6)

- Status: accepted. No change to the public API of `temenos` (a codemod is a file in the package, not an export). The owner chose,
  from three questions: report-only plain upgrade; codemod files in the package with applied ids recorded in the project;
  the runner now with no codemod shipped yet.
- Decisions:
  1. **`tmn upgrade` reports and does not touch anything**: the installed and wanted versions of `temenos` and the `@temenos/*`
     packages, the pending codemods, and the steps (`bun update ...`, `tmn upgrade --codemods`, `tmn doctor`, `bun test`). No
     network request: it does not look for new versions (that is `bun outdated`), so it works offline and cannot be fooled by a registry.
  2. **A codemod is `codemods/<id>.ts` in the `temenos` package** (added to `files`), a default export
     `{ id, since, summary, transform(file, source) => string | undefined }`; `id` must equal the file name. They run in the order of
     `since` (then id), each seeing the output of the one before. `transform` must do nothing on code that is already up to date.
     Codemods are loaded with `import()`, so they may use `oxc-parser` (a dependency) for syntax-tree edits as `tmn gen` does.
  3. **Tracking: `temenos.lock.json`** at the project root, `{ "codemods": ["id", ...] }`, committed. `tmn new` writes it with every
     codemod the release ships (a new app is already current). A project without it counts every codemod as pending; a lock that
     does not parse is `LOCK_INVALID`. A codemod that changed nothing is recorded too.
  4. **`--codemods` plans everything in memory first**: all `.ts`/`.tsx` files of the project except `node_modules`, `dist`, `templates`,
     dot folders and `.d.ts`; shows a unified diff per file (a small LCS diff in `src/cli/diff.ts`, no dependency) and applies on
     `--yes` or a yes answer. A codemod that throws is `CODEMOD_FAILED` naming it and the file, and nothing is written, lock included.
  5. **`--from <folder>`** reads codemods from a folder instead of the package: how a codemod is tried before a release, and how the
     tests feed fixture codemods.
  6. **None ships yet** (`codemods/` holds only `.gitkeep`): there are no breaking changes before the first release. The release skill
     now asks for a codemod for every mechanically rewritable breaking change.
- Proof: `test/cli-upgrade.test.ts` (10 tests): the diff format; the lock written by `tmn new`; the report; preview without change;
  apply in `since` order across two codemods, only files that change are touched, a second run does nothing; one failing codemod
  changes nothing; malformed codemod and lock; `node_modules` untouched; a missing lock file.
- Not done: codemods for plugins' own releases (only `temenos` ships them); a codemod that edits non-TypeScript files (`package.json`,
  `.env.example`); looking up newer versions.

## ADR-071: A compiled binary cannot read `package.json` at run time

- Status: accepted (2026-12-12)
- Found by: the Phase 6 exit check (`test/phase6-exit.test.ts`): an app grown through the CLI with the `jwt` plugin, built with `tmn build --binary`, died at start with `Cannot find module '../package.json' from '/$bunfs/root/...'`.
- Cause: `src/version.ts` read the package's own version with `createRequire(import.meta.url)('../package.json')`. `definePlugin` imports it for the version check, so every app that uses any plugin crashed as a binary. The Phase 5 binary test used an app with no plugin and could not see it.
- Decision: a static `import pkg from '../package.json' with { type: 'json' }`. Bun inlines the JSON into `dist/` and into a compiled binary; `tsc` only emits declarations, so it is unaffected. No public API change.
- Proof: `phase6-exit.test.ts` runs the binary with a plugin, against Postgres. All gates pass.
- Lesson: any file read at run time by framework code (`readFile`, `require` of a path) breaks in a binary. Checked `src/` outside `cli/`: the rest reads user data (local storage) or loads the optional `zod` by name, which is not a bundled file.

## ADR-072: The AI kit is tested against the release (Phase 7)

- Status: accepted. No change to the public API.
- Context: the kit (`packages/temenos/ai/`) was seeded in Phase 0 and `AGENTS.app.md` was kept current task by task, but the five
  skills were still the first draft: `temenos-new-app` used `--db drizzle` (the flag is `--database postgres`), `temenos-plugin`
  named a `runContractSuite` that does not exist, `temenos-upgrade` described a flow `tmn upgrade` does not have (ADR-070).
  An agent believes the kit, so a wrong flag is a wrong app.
- Decisions:
  1. **`test/ai-kit.test.ts` checks the kit against the code**: every `tmn <command>` and `--flag` the kit names exists on that
     command; every `@temenos/*` package is in `plugins/`; every `temenos/...` import path is in `exports`; every `xContract(` is
     exported by `temenos/testing/contracts`; skills have `name` = folder and a description; `AGENTS.app.md` links every skill;
     placeholders are ones `tmn new` can fill; no forbidden example domain and no other framework named. The `tmn new` line of the
     new-app skill is run for real.
  2. **`tmn ai` and `tmn mcp` are allowed before they exist** (an allow-list in the test): the kit already tells agents to use them,
     and the next Phase 7 tasks build them. The list shrinks to nothing when they land.
  3. **The seed in `.claude/skills/temenos-build/assets/ai-kit/` is now stale on purpose**: `packages/temenos/ai/` is the source.
- Not done: `llms.txt` (next task; the kit points at it), installing the kit (`tmn ai install`), and the agent evaluation.

## ADR-073: `llms.txt` and `llms-full.txt` come from the guides at package build (Phase 7)

- Status: accepted. No change to the public API; two files added to the package.
- Context: DESIGN §22 wants the docs condensed for agents and shipped at `node_modules/temenos/llms.txt`, matching the installed
  version. There is no docs site yet (Phase 8), only `docs/guides/*.md` with tested snippets pulled in by
  ` ```ts include=snippets/<topic>/<file>.ts#<region> ` blocks, and no resolver for them.
- Decisions:
  1. **One generator, `packages/temenos/scripts/llms.ts`**, run as the last step of the package `build`; the outputs are build
     artifacts (git-ignored, in `files`). The docs site can reuse `inlineIncludes`/`buildLlms` later instead of a second implementation.
  2. **`llms-full.txt`**: every guide in order (`create-app` first, then alphabetical), includes replaced by the snippet code
     (region markers removed, dedented), each page behind an `<a id="slug">` anchor, pages separated by `---`.
     **`llms.txt`**: title, summary, version, and one line per guide, `[Title](llms-full.txt#slug): first paragraph`. Links point into
     the full file because there is no URL to link to yet; the docs site build can emit real URLs.
  3. **It fails rather than guess**: a missing include file or region, an include that leaves the docs folder, a page with no title
     or no description paragraph, or two pages with one title stop the build. No timestamps: the output is the same every run.
  4. **The package version is in both files**, so an agent can tell what they describe.
- Proof: `test/llms.test.ts` (11 tests: include resolution and its failures, order, anchors, every real guide present with its
  code and no include left, determinism, the forbidden-words rules over the output, packaging); `pack:smoke` installs the tarball
  outside the workspace and checks the files and the AI kit are there with the right version.
- Not done: API reference from TSDoc and the CLI/error-code pages built from data (Phase 8, the docs site); a size budget for
  `llms-full.txt` (149 KB now, about 37k tokens).

## ADR-074: `tmn ai install|update` and the kit in `tmn new` (Phase 7)

- Status: accepted. The command and the `--no-ai` flag are in DESIGN §22; no change to the public API of `temenos`.
- Context: the kit must reach the user's project, stay current after an upgrade, and not destroy what the user wrote in
  `AGENTS.md` (every team adds its own rules there).
- Decisions:
  1. **`AGENTS.md` has a managed block** between `<!-- temenos:begin ... -->` and `<!-- temenos:end -->`: `install`/`update` rewrite
     only that part; a file without the block gets one appended; a missing file is created with `# <app name>` above it. The skills,
     `CLAUDE.md` (`@AGENTS.md`, appended when missing) are handled whole.
  2. **`install` and `update` are one operation**: compare the kit with the project, create what is missing, and change what
     differs. Creating needs no question; changing an existing file prints the diff and needs `--yes` or a yes (`tmn add`'s rule;
     `applied: false` under `--json` without `--yes`).
  3. **The stack in `AGENTS.md` is read from the project** (`@temenos/*` dependencies in `package.json`, `validation` from
     `temenos.config.ts`), not stored, so there is no second file to drift and a hand-edited project is described as it is.
  4. **`.claude/skills` is a relative symlink to `../.agents/skills`**; when it is already a real folder (or links are refused) each
     skill is copied into it and the other skills there are left alone. Reported as `claude: symlink | linked | copy`.
  5. **`tmn new` writes the kit as ordinary generated files** (they are in `files`), then makes the link; `--no-ai` skips both.
- Proof: `test/cli-ai.test.ts` (13 tests: new with and without the kit, stack names, create, idempotence, preview and apply, the
  managed block with the user's notes kept, an AGENTS.md or CLAUDE.md that exists, a real `.claude/skills` folder, detection, usage
  errors); `pack:smoke` runs `tmn new` and `tmn ai update` from the installed tarball. `test/ai-kit.test.ts` no longer allows `tmn ai`
  to be missing.
- Not done: plugin-shipped skills installed by `tmn add` (next tasks), `tmn doctor` warning about an out-of-date kit, removing a
  skill the kit no longer ships (an update only adds and changes).

## ADR-075: `tmn mcp` is a small stdio server written here, tested against the official client (Phase 7)

- Status: accepted. DESIGN §22 names the command and eight tools; the tool names below beyond those eight are an extension, marked
  for the owner's review. No change to the TypeScript API of `temenos`.
- Verified against `@modelcontextprotocol/sdk` 1.32.2 (installed in a scratch folder and read, not recalled): newline-delimited
  JSON-RPC on stdio; latest protocol `2025-11-25` (also `2025-06-18`, `2025-03-26`, `2024-11-05`); `initialize` answers the client's
  version when supported, else the latest; `tools/list` returns `{ name, description, inputSchema (type object), annotations }`;
  `tools/call` returns `{ content, structuredContent?, isError? }` and tool failures belong in `isError`, protocol errors are for an
  unknown tool or method.
- Decisions:
  1. **No SDK at run time.** The SDK depends on express, hono, jose, ajv, zod and about a dozen more, for HTTP transports and features
     (resources, prompts, sampling, tasks) that a tool server does not use; `temenos` installs into every user's project. The part we
     need is ~150 lines (`src/cli/mcp/protocol.ts`, no dependency, knows nothing about `tmn`). **The SDK is a devDependency only**:
     `test/cli-mcp.test.ts` connects its `Client` over stdio to a real `tmn mcp` process, so the protocol is proven against the
     reference implementation, not against our reading of it. If the protocol grows beyond tools, reconsider.
  2. **A tool is one `tmn` command run in process with `--json`**; its answer is the command's own envelope as `structuredContent`
     and text, `isError` when `ok` is false. One mapping table (`src/cli/mcp/tools.ts`), checked against the real command flags by
     a test, so a renamed flag fails a test and not an agent.
  3. **Safety by construction:** no tool takes a folder (it runs in the project `tmn mcp` was started in); no `dev`/`start`/`new`/
     `eject`; `add_plugin`/`remove_plugin` preview unless `apply: true`; `db_migrate`/`db_seed`/`remove_plugin` carry
     `destructiveHint`, read-only ones `readOnlyHint`; calls run one at a time (they share the project and this process's
     environment). A wrong argument is a tool error that names the problem, so the model corrects it.
  4. **Extension beyond the eight tools of DESIGN §22:** `gen_job`, `gen_event`, `gen_error`, `gen_guard`, `remove_plugin`, `graph`,
     `db_generate`, `db_seed`. `db_migrate` is useless without `db_generate`, and the skills use the others; all are existing
     commands. Say if any should go.
- Proof: `test/cli-mcp.test.ts` (13 tests): protocol cases in process (version negotiation, notifications, ping, parse and batch
  errors, argument checks, a stream split mid-line); the tool table against the command flags; the SDK client against a spawned
  `tmn mcp` (initialize, list, gen_module, routes, doctor, run_tests, an error as isError, add_plugin preview, concurrent calls);
  `pack:smoke` runs `tmn mcp` from the installed tarball.
- Not done: refusing `db_migrate` on a non-local `DATABASE_URL` in the server itself (the description and annotation ask the agent
  and client to confirm; the CLI has no such guard either); output paging for a very large `openapi` document; `.mcp.json` written
  by `tmn new` (each agent has its own config file).

## ADR-076: Plugins ship skills; `tmn add` installs them (Phase 7)

- Status: accepted. DESIGN §22 already says "plugins may ship their own skill (`skills/` folder in the plugin package), installed by
  `tmn add`"; no change to the public API of `temenos`.
- Decisions:
  1. **Which packages:** the dependencies of the project that are `@temenos/*` or carry the `temenos-plugin` keyword, with
     `skills/<name>/SKILL.md` (the whole folder is copied, references included). Found in `node_modules` here or in any folder above
     (workspaces). Nothing else is read, so an arbitrary dependency cannot put text in front of an agent.
  2. **Ownership in `temenos.lock.json`**: `{ "codemods": [...], "skills": { "<skill>": "<package>" } }`. It is what lets `tmn remove`
     delete exactly what a plugin installed, and what separates a plugin's skill from one the user wrote. `readLock`/`lockText` keep
     both, so `tmn upgrade --codemods` no longer rewrites the file without them.
  3. **A skill is skipped, with its reason, rather than failing the command** (the plugin is already installed when it is found):
     invalid front matter or a `name` that differs from the folder; a name that belongs to the kit, to an earlier plugin (the first
     alphabetically keeps it), or to a folder the user has that no plugin installed. Reported in `skipped` and on stderr.
  4. **When:** `tmn add` after `bun install` (so the package exists; with `--no-install` it installs what is already there and
     says to run `tmn ai update`), only for that package and only overwriting what that package installed; `tmn remove` deletes the
     owned skills; `tmn ai install|update` brings in every plugin's skills and shows changes to existing ones as any update (needs a
     yes). A project without the kit (`--no-ai`) gets none from `tmn add`.
  5. **Authors:** `tmn plugin check` has a `skills` check (valid front matter, name = folder, a real description, and `skills` in
     `files`, which npm would otherwise leave out); `tmn new plugin` ships a skill to fill in.
- Proof: `test/cli-skills.test.ts` (13 tests): add (all files, link, owner record, preview, package not installed, no kit, real
  `.claude/skills` folder), remove, discovery rules, install, a changed skill, skipped skills with reasons, name clashes between
  plugins, and the plugin check on a new plugin and on broken skills; `pack:smoke` checks the plugin template from the tarball.
- Not done: official `@temenos/*` plugins ship no skills yet (AGENTS.md covers them; a skill per plugin is worth writing from the
  agent evaluation's findings); `tmn ai update` does not delete the skill of a package that has gone from `package.json`
  (only `tmn remove` does); `tmn doctor` does not warn about a skill that is out of date.

## ADR-077: The AI kit evaluation harness and what its first run found (Phase 7)

- Status: accepted. The runner and prompt follow `quality-gates.md`; the contract in the prompt was the owner's choice (asked
  2026-12-12: "add a short API contract to the prompt", and "harness now, the owner runs both agents": no agent CLI exists on
  the build machine).
- Decisions:
  1. **The standard description gets an API contract** (`ai/eval/PROMPT.md`): fixed routes, fields, status codes and error codes
     for the acceptance tests, and nothing else; modules, tables, layout and extra routes stay the agent's. The contract follows
     the framework's defaults (`{ data, meta }` pages, POST answers 201, ids as the tables define them), so an agent that uses the
     kit as written is not penalised for it.
  2. **`scripts/eval.ts prepare|check|clean`** (`bun run eval`): packs `temenos` and every plugin, makes a workspace whose
     `overrides` point every `@temenos/*` dependency at the tarballs (the packages are not on npm), creates an empty database,
     and puts `TASK.md` in front of the agent. `check` migrates a *fresh* database (so forgotten migrations show), runs `tmn doctor`,
     the type-check, the app's own tests (at least 8 pass) and the acceptance tests, reporting each acceptance test by name
     (Bun's JUnit reporter).
  3. **Acceptance tests use real Better Auth sign-ups and fake logins** (`t.request(..., { user })` with the sign-up's id), so
     foreign keys to the `user` table hold, and the fake mail and queue to observe the reminder. They are copied into the app only
     for the run.
  4. **`ai/eval` is excluded from the package** (`files: ["!ai/eval"]`; `pack:smoke` checks the installed package has no such folder).
  5. **Findings go to the kit, except two that were real framework defects** and are fixed with the owner's standing rule that
     test-behaviour fixes need no API approval: the missing `@elysiajs/eden` dev dependency in generated apps, and jobs/listeners
     not joining a rollback test's transaction (`runBound`). Details in `design/AI-EVAL.md`, Run 0.
- Proof: the harness run against a solution built from the kit passes 16 of 16; the same run failed in the places that became
  findings 1-4. `test/cli-new.test.ts`, `test/rollback-jobs.test.ts`, `test/ai-kit.test.ts`.
- Not done: the agent runs themselves (the PROGRESS task stays open); a second reference that fails on purpose (a mutation
  check of the acceptance tests); a size budget for `AGENTS.md` (22 KB, about 6k tokens, loaded every session: worth measuring in
  the runs whether agents read all of it).

## ADR-078: More databases: Drizzle dialects, Prisma, Kysely (before Phase 8)

- Status: accepted (owner approved 2026-12-12); scope and design choices are the owner's.
- Decisions:
  1. **Scope:** MySQL/MariaDB and SQLite (bun:sqlite, libsql/Turso) through Drizzle; `@temenos/prisma`; `@temenos/kysely`.
  2. **Packaging:** `@temenos/drizzle` stays Postgres by default. `@temenos/drizzle/mysql` and `@temenos/drizzle/sqlite` are dialect entry points with their own column helpers and error classifier. `tmn new --database` gains `mysql` and `sqlite`.
  3. **Prisma depth: contract only.** Transactions with nesting, `ping`, constraint mapping (P2002 → DUPLICATE, P2003 → REFERENCE_ERROR), cron lock, outbox, rollback tests, `tmn db` via `prisma migrate`. Users write queries with Prisma and routes with `routes()`. `resource()`, column helpers and `paginate()` come later.
  4. **Postgres-only parts degrade clearly:** the queue defaults to in-memory or BullMQ (Redis), never pg-boss; cron uses the dialect's lock where one exists (MySQL `GET_LOCK`) and warns about single-instance operation where not (SQLite); `tmn doctor` names each. Nothing silently loses durability.
- Order: MySQL, SQLite, Prisma, Kysely. Each library's API is verified against installed types first.
- Public API additions to approve: the two entry points, the two packages, the new `--database` values.

## ADR-079: Further plugins and features before Phase 8

- Status: accepted (owner approved 2026-12-12); the owner chose "all" of the suggested additions (2026-12-12). New contracts still get designed in DESIGN first.
- Scope: serverless Postgres drivers, read replicas, multi-tenant helpers, MongoDB (contract only); SMTP, Twilio, GCS, Azure Blob, SQS, RabbitMQ, Memcached, Cloudflare KV, OAuth-only and API-key auth, OpenTelemetry, Meilisearch, Typesense, Stripe, Razorpay; feature flags, WebSocket/SSE, i18n.
- Rules: one provider per contract; new contracts (Search, Payments, Flags, Realtime) are designed in DESIGN before code; anything Postgres-only degrades clearly as in ADR-078. Order follows PROGRESS: databases first, then mail/SMS, storage, queue, cache, auth, observability, search, payments, framework features.
- Risk noted: this is large. Phase 8 (docs, `0.1.0`) waits for it, as the owner asked; the owner may cut items at any time.

### ADR-078 progress: MySQL (2026-12-12)

- `@temenos/drizzle/mysql` and `/mysql/columns` are in. Findings that shaped it:
  1. **No `RETURNING` on MySQL.** `resource()`, `defineFactory()` and `updateVersioned()` go through `src/dialect.ts` (`insertReturning`, `updateReturning`, `deleteWhere`): Postgres (and later SQLite) use `RETURNING`; MySQL inserts, then reads the row back by primary key (the insert id, the value given, or a `$defaultFn` key made first). It needs a single-column primary key; a composite key on MySQL throws a clear error.
  2. **Times are UTC `DATETIME(3)`** with `utc_timestamp(3)` defaults, so values round-trip whatever the server or session time zone (`TIMESTAMP` converts through the session zone).
  3. **Outbox claim** is lock (`FOR UPDATE SKIP LOCKED`), update, read in one transaction, since MySQL cannot update from a `LIMIT` subquery or return rows. Needs MySQL 8.0+ or MariaDB 10.6+.
  4. **`tryLock` uses `GET_LOCK(name, 0)`**, taken and released on the one connection a transaction holds; names over 64 characters are hashed.
  5. **Classifier** reads `errno` (1062 unique, 1452 and 1451 foreign key, 1048 and 1364 not-null, 3819 and 4025 check) and finds the columns from the schema's unique indexes, since MySQL names an index, not its columns. Not-null looks the column up across the schema's tables (the error names no table).
  6. The `mysql2` driver refuses the default MySQL 8 password exchange over a plain connection; the tests set `allowPublicKeyRetrieval` for the local, throwaway test database only. Apps should use TLS or a native-password user.
- Not yet: `tmn new --database mysql`, `tmn db` per dialect, `tmn doctor` notes, the AI kit text (task 3 of Phase 7b).

### ADR-078 progress: SQLite (2026-12-12)

- `@temenos/drizzle/sqlite` and `/sqlite/columns` are in (`bun:sqlite` and libsql, local or Turso). Findings that shaped it:
  1. **Drizzle's `bun:sqlite` transactions are synchronous.** An `async` callback is not awaited: the transaction commits before the awaits finish (seen in the probe: the row stayed after a "completed" transaction). So the plugin runs `begin immediate` / `commit` / `rollback` itself, with savepoints for nested ones. libsql has native async transactions and is used as it is.
  2. **One connection per transaction on a file,** in WAL mode, so a request never lands inside another request's transaction. An in-memory database has one connection, so its transactions run one at a time (tests, not servers).
  3. **No SQLite busy wait.** `bun:sqlite` and a local libsql file block the process while they wait for a lock, which would stop the very transaction being waited for (a measured 5 s deadlock). Transactions on a local file queue behind an in-process lock instead; a plain write made during another transaction fails at once with `SQLITE_BUSY`. Reads are fine under WAL. A remote Turso server needs no queue. This is the one behaviour that differs from Postgres in a way an app can notice; it is documented in the database guide.
  4. **The `database()` wrapper cannot be a transaction handle:** handing it back to itself recurses forever. An in-memory database gets a plain Drizzle client over its connection for that.
  5. **`bun:sqlite` runs only the first statement of a string,** so each pragma is its own call (the first version silently left foreign keys off).
  6. **No `tryLock`:** SQLite has no lock shared between processes. Cron falls back to core's existing "no lock" warning and runs on every instance.
  7. **Times are epoch milliseconds** (`integer` with `timestamp_ms`), defaults from `unixepoch('subsec')` (SQLite 3.42+; libsql 3.45 and Bun's build have it).
  8. **Classifier** reads the extended result code (`errno` in `bun:sqlite`, `rawCode` in libsql: 2067 and 1555 unique, 787 foreign key, 1299 not-null, 275 check) and the table and columns from the message. SQLite names no column for a foreign key and cannot say whether a parent is missing or still referenced, so those have no `fields` and no `referenced`.
- Not done: a run against a real Turso server (needs an account); `tmn new --database sqlite`, `tmn db`, `tmn doctor` text, the AI kit (task 3 of Phase 7b).


### ADR-078 progress: CLI and doctor per database (2026-12-12)
- `tmn new --database postgres|mysql|sqlite|none`. Templates take a dialect overlay: a sibling folder `<folder>@<dialect>` replaces same-path files of the base (`readTemplate(folder, values, variant)`); `tmn gen` tries `<folder>@<dialect>` first, project copy before packaged. The dialect of an existing app is read from `drizzle.config.ts` (`src/cli/dialect.ts`).
- pg-boss is Postgres only: refused by `new` and `add` on MySQL/SQLite, not offered when asking, queue default `none`.
- `tmn db migrate` and the migration scan are per dialect (MySQL `MODIFY/CHANGE COLUMN`; SQLite table rebuild is one warning, not a drop plus rename).
- `tmn doctor` has a `database` check: queue durability, cron lock (`GET_LOCK` on MySQL; warning on SQLite only when the code uses `cron()` and no BullMQ), SQLite `SQLITE_BUSY` note. Doctor's routes-no-database check allows `@temenos/drizzle/mysql|sqlite` (and `/columns`).
- Not done: a MySQL end-to-end through the CLI (covered by the plugin's own MySQL tests and the static generation tests).

### ADR-078 progress: Prisma (2026-12-12)
Verified against Prisma 7.10.1 with `@prisma/adapter-pg` (no Rust engine; the client is generated from the schema).
1. **Structural client.** `prisma(client)` takes anything with `$transaction`, `$queryRawUnsafe` and `$executeRawUnsafe`, so the plugin imports nothing from the generated client and a real `PrismaClient` is assignable (checked against a generated one; `fn: (tx: any)` because the handle type is generated per schema).
2. **Savepoints for nesting.** Prisma has no nested transaction: `transaction(fn, outer)` runs `SAVEPOINT` / `ROLLBACK TO` / `RELEASE` on the open handle. `database()` works unchanged because the transaction handle exposes the same model delegates.
3. **Prisma ends an interactive transaction after 5 s** (waits 2 s for a connection). Exposed as `prisma(db, { transaction: { timeout, maxWait } })`; the cron lock uses its own `lockTimeoutMs` (10 min).
4. **Classifier** reads the code Prisma gives (`P2002`, `P2003`, `P2011`) and, for raw queries (`P2010`) and checks, the database's own code under `meta.driverAdapterError.cause`. It reports the constraint name only (never the row's values, which the check-constraint error carries in `detail`). Prisma gives no field names, so there is no `field` in the answer. A delete of a referenced row is `referenced: true`.
5. **Outbox and files** are plain SQL on tables the user maps with models (`@@map`); the table name is checked to be a plain identifier. Cron lock is `pg_try_advisory_xact_lock`. **Postgres only** for now: MySQL and SQLite through Prisma are not verified.
6. **Prisma queries are lazy** (a thenable that runs when awaited): fine for the plugin, but a test hook that returns one without `await` never runs it.
7. **CLI.** `tmn add prisma` (templates `database-prisma`, `.gitignore` entry for the generated client; a `.gitignore` inside the output folder makes `prisma generate` refuse). `tmn db generate` = `prisma migrate dev --create-only` and removes the empty migration Prisma writes when nothing changed (unless `--custom`); `migrate` = `migrate deploy`; `studio` = `prisma studio`. `tmn db seed`, `tmn gen resource` and the SQL migration warnings are Drizzle only and say so. Prisma's `db push --accept-data-loss` asks for the user's explicit consent in its own guard, so nothing here uses it.
- Not done: `tmn new --database prisma`, Prisma on MySQL/SQLite, `resource()` over Prisma, migration warnings for Prisma SQL.

### ADR-078 progress: Kysely (2026-12-12)
Verified against Kysely 0.29.9 with `pg`.
1. **Structural instance.** `kysely(db)` takes anything with `transaction().execute(fn)`; raw SQL goes through Kysely's own `sql` tag (so `kysely` is a peer dependency). `database()` works unchanged: a Kysely transaction has the same query builders.
2. **Savepoints** by raw `SAVEPOINT` / `ROLLBACK TO` / `RELEASE` on the open transaction (Kysely has no nested transaction), the cron lock is `pg_try_advisory_xact_lock`, outbox and files are plain SQL on tables the user creates (table names checked as plain identifiers). Postgres only for now.
3. **Classifier** reads the `pg` error (`code`, `constraint`, `detail`, `column`): unlike Prisma it can name the columns (from `Key (col)=(…)`, never the values) and tell a still-referenced delete (`referenced: true`). Column names are the database's, as Kysely has no schema object to map them to property names.
4. **CLI.** `tmn add kysely` (templates `database-kysely`: `db.ts`, `types.ts`). Kysely has no migration CLI, so `tmn db *` and `tmn gen resource` refuse with a clear message; `tmn doctor` skips the migration check.
- Not done: `tmn new --database kysely`, Kysely on MySQL/SQLite, Kysely `Migrator` wrapper.

### ADR-078 progress: serverless and hosted Postgres (2026-12-12)
- **No new API and no new entry point.** The plugin only needs `transaction()` and `execute()` from the Drizzle client and reads the `pg` error fields, so any Drizzle Postgres driver works. Verified, with the same four checks (transactions and savepoints, constraint classification naming schema properties, cron lock, outbox claim), over `bun-sql`, `node-postgres`, `postgres.js` and `neon-serverless`.
- **Neon is tested through Neon's own wire path** (its serverless driver over a WebSocket proxy: `ghcr.io/neondatabase/wsproxy`, compose service `wsproxy`, port 15430) against the local Postgres, not against Neon's service. `neon-http` has no interactive transactions (`No transactions support in neon-http driver`): `transaction()` rethrows that with the driver to use instead.
- **Supabase** and the Postgres flavour of **PlanetScale** are plain Postgres (node-postgres); the transaction pooler needs prepared statements off, and the cron lock is a transaction-level advisory lock, so it works through it. PlanetScale MySQL is `@temenos/drizzle/mysql`; its HTTP driver is not supported (not verified).
- Not done: runs against the hosted services (need accounts), a `tmn new --driver` choice (the template stays on Bun's `SQL`).

### ADR-078 progress: read replicas (2026-12-12)
Public API addition approved by the owner: `database(primary, { replica })`, with reads going to the primary after a write in the same request (both choices were the recommended ones).
1. **What is a read.** A fixed set of top-level members: `select`, `selectDistinct`, `selectDistinctOn`, `$count`, `query` (Drizzle) and `selectFrom` (Kysely). Everything callable that is not in it (`insert`, `update`, `delete`, `execute`, `transaction`, `with`...) goes to the primary and marks the request as having written. Raw `execute` is treated as a write because it may be one. Prisma's model methods are nested one level deeper and are not routed.
2. **Read-your-writes.** The mark lives on the request's root context (a `WeakSet`, shared with the contexts `withContextOverride` derives), set by those calls and by `transaction()` itself. Nothing is tracked outside a request or job, so there everything uses the primary: stale reads in a script would be a worse default than no replica.
3. **Transactions** always use the primary's transaction handle; the replica is never part of one. `/ready` checks the primary.
4. Verified with fakes in core (8 tests) and with two real Postgres databases standing in for primary and replica (rows differ, so the answer says which served it).
- Not done: a lag budget or health check for the replica, routing for Prisma.

### ADR-078 progress: multi-tenancy (2026-12-13)
Public API approved in direction by the owner (scope: row-level and schema per tenant; isolation by Postgres row-level security; tenant from a `createApp` resolver). The names below are mine and listed for review.
1. **Core.** `createApp({ tenant })` takes a resolver `(request, user) => id | null`; `tenantFromHeader`, `tenantFromSubdomain({ base })`, `tenantFromUser(field)` ship with it. It runs after the user is resolved and calls `setTenant`. `currentTenant()`, `withTenant(id, fn)` (a derived context, so it nests and ends with `fn`) and `requireTenant()` (`400 TENANT_REQUIRED`). Ids are validated once, `^[A-Za-z0-9_-]{1,64}$` (`400 INVALID_TENANT`), because they end up in SQL settings and schema names.
2. **No tenant is not an error by itself.** Public routes and platform code have none. Isolation fails closed in the database instead: with RLS, no tenant means no rows and failing inserts; `requireTenant()` gives the explicit 400 where wanted.
3. **Applied inside `transaction()` only.** `set_config('app.tenant_id', id, true)` and `set local search_path` are transaction-local, which is also what makes them safe on pooled connections (checked: the next user of the connection sees no tenant). Queries outside `transaction()` are not scoped; with RLS they match nothing. Making plain `db` calls open an implicit transaction would need replaying the query builders, which was judged too fragile. Savepoints inherit the outer transaction's setting.
4. **`tenantId()` defaults to `current_setting('app.tenant_id')`** (no `missing_ok`), so an insert outside a tenant's transaction fails loudly and nothing writes a tenant id by hand; `tenantPolicy()` uses `missing_ok` so reads fail empty. drizzle-kit 0.31 emits `ENABLE ROW LEVEL SECURITY` and the policy from `.enableRLS()` and `pgPolicy` (verified).
5. **Superusers and table owners bypass RLS**; the tests connect as a role that owns nothing, and the guide says so first. `FORCE ROW LEVEL SECURITY` is not emitted by Drizzle.
- Amended 2026-12-14 (no API change): after a transaction that set `app.tenant_id`, Postgres keeps the setting on that connection as `''`, not unset. On a reused pooled connection a request without a tenant then read as tenant `''`: its insert got `tenant_id = ''`, passed the policy, and later tenant-less queries saw that row. CI caught it as a flaky test. `tenantId()` now defaults to `nullif(current_setting(s, true), '')` (no tenant → null → the NOT NULL constraint fails the insert, still loudly), and `tenantPolicy()` compares with the same expression, so `''` never matches. Apps that generated migrations from the old helpers need a new migration (`tmn db generate`) to pick up the new default and policy. A test pins one connection so the reuse is certain.
- Amended 2026-12-17 (owner's approval; no API change): "savepoints inherit the outer transaction's setting" left a savepoint of another tenant unscoped. `withTenant('b', () => transaction(...))` inside tenant a's transaction ran as a, and in `testApp(app, { database: 'rollback' })` every request is a savepoint of the test's transaction, so row-level security never applied there (tenant inserts failed, reads saw nothing). A savepoint whose tenant differs from the transaction's setting now sets its own (`set_config(..., true)`, `set local search_path`) and puts the outer value back when it is released, because a local setting lasts to the end of the whole transaction; a savepoint that rolls back needs nothing, Postgres undoes its settings with it. A savepoint of the same tenant still inherits. Verified with 3 tests on Postgres (another tenant's savepoint, one that rolls back, a rollback test with two tenants and a tenant-less request).
- Not done: MySQL and SQLite (no RLS; `currentTenant()` only), creating tenant schemas and running migrations in them, tenant-aware cache keys, queue jobs and files, an implicit-transaction mode.

### Audit of production readiness (2026-12-13)
Requested by the owner. Findings, fixes and open items are in `design/AUDIT.md`. Three were fixed on the spot (chunked bodies bypassed the body limit; CI skipped the database tests; JWT verification pinned no algorithm and accepted tokens without `exp`). The chunked-body cap is twice the largest limit rather than the exact limit so that a request declaring a length over its limit still reaches the check that answers with the standard 413 body (an exact cap made the server answer first with a plain-text 413). Open items O1-O9 are for the owner to order; none changes the public API except a possible `AbortSignal` on routes (O1) and a `--deploy` choice (O3), which need approval first.

Audit follow-up (2026-12-13): O1, O2 and O4 of design/AUDIT.md are fixed without new public API.
A request the timeout answered is marked cancelled (`cancelRequest`, internal): `transaction()` throws
`REQUEST_TIMEOUT` instead of opening, and rolls back instead of committing; writes outside
`transaction()` are not covered, and an `AbortSignal` for routes was not added (it would be public API).
While the server listens, `unhandledRejection` is logged and sent to `ErrorTracker` (the app keeps
running) and `uncaughtException` is logged, sent, followed by a shutdown of at most 5 s and exit 1.
Memory fallbacks of the rate limiter and cache warn once in production (`warnPerInstance`), and
`tmn doctor` has a `shared-state` check.

### ADR-079 progress: MongoDB (2026-12-13)
Verified against the `mongodb` driver 7.10 (types read, run against a one-node replica set in Docker). Owner chose: `database(client)` wraps collections; outbox and files as collections the plugin creates.
- **`database()` is the package's own,** not core's, because a Mongo transaction is a `ClientSession` passed in every call, not a client you can swap. It wraps core's `database()` (so open transactions are found the usual way) and makes `collection()` return a proxy that looks up the session **at call time**: a collection made once at the top of a file (the usual way) joins transactions. Session goes in the options argument at the position each method takes it (`OPTIONS_AT`); `db.command` and `db.aggregate` too.
- **One internal hook in core:** reading `Symbol.for('temenos.activeTransaction')` off a core `database()` wrapper answers the open handle. Not exported, not documented as API; it is how plugins whose client cannot be swapped find the transaction.
- **No savepoints:** a nested `transaction()` joins the outer one (its rollback is the outer's), and an error in a transaction aborts it on the server. Documented in the guide and the kit. Manual `startTransaction`/`commitTransaction`, not `withTransaction`, which would re-run the callback (and re-emit its events) on a transient error.
- **Classifier:** codes 11000/11001/12582 → `unique` with `keyPattern` fields and the index name as `constraint`; 121 → `check`. No foreign-key or not-null.
- **Outbox/files:** documents with `_id` = event id / file key; claim is one atomic `findOneAndUpdate` per event (no skip-locked needed). Indexes are created in `onStart`.
- **Cron lock:** upsert on `{_id: key, expiresAt < now}`; a held lock makes the upsert hit a duplicate `_id`, which means "someone else has it". Released by deleting its own token; expiry (10 min) frees a lock whose holder died.
- Not done: a real Atlas run; `tmn new --database mongodb`; the tenant helpers and read replicas for MongoDB; change streams.

### ADR-079 progress: SMTP and Twilio (2026-12-13)
- **`@temenos/smtp`** uses nodemailer 10.6.6 (API read from the installed types; `createTransport(url)`, `sendMail`, `SMTPError.responseCode/code`). The connection is one secret, `SMTP_URL`; options `from`, `replyTo`, `pool`. Retry: the server's reply code decides (5xx permanent, 4xx temporary); with no reply, `EAUTH`/`EENVELOPE`/`EMESSAGE` are permanent and a lost connection is retryable. SMTP cannot de-duplicate, so the idempotency key only becomes the `Message-ID` (documented). Tests run against a small SMTP server written for the test (no Docker). Not tested: a real server over TLS, SES, Mailgun.
- **`@temenos/twilio`** talks to `POST /2010-04-01/Accounts/{sid}/Messages.json` (form body, basic auth with Account SID and Auth Token), read from Twilio's documentation (not from memory): parameter names `To`, `From`/`MessagingServiceSid`, `Body` or `ContentSid` + `ContentVariables` (a JSON object string), error body `{ status, message, code, more_info }`, 429/500/503 retryable. A template name maps to a text with `{{variables}}` or `{ contentSid }`; an unlisted `HX…` name is a Content SID; anything else is refused before a request. No idempotency header exists. Not tested: a real Twilio account.
- Not done: `tmn new --mail smtp`; API keys (SID/secret) instead of the Auth Token; delivery status callbacks.

### ADR-079 progress: GCS and Azure Blob (2026-12-13)
Both talk to the storage service's REST API with `fetch` and Node crypto: no SDK, so nothing to install or keep up to date beyond Temenos. API details were read from Google's and Microsoft's documentation, and both run against real emulators (fake-gcs-server, Azurite) in `docker-compose.yml`.
- **`@temenos/gcs`:** JSON API (`uploadType=media`, `alt=media`). Auth: `GCS_CREDENTIALS` (service account key JSON) signs a JWT (`RS256`, scope `devstorage.read_write`, 1 hour) for a token, cached until a minute before expiry; without it, the metadata server (Cloud Run, GKE, Compute Engine); with a custom `endpoint` (emulator) no auth. **Signed links need the key** (only a key can sign), so they throw clearly on metadata-only credentials (signing through IAM `signBlob` is not done). V4 signing: path-style URL, only `host` signed, `UNSIGNED-PAYLOAD`, hex signature. The emulator does not verify signatures, so the test rebuilds the canonical request from the URL and checks the signature with the public key: this shows the implementation follows the documented algorithm, not that Google accepts it (that needs a real bucket).
- **`@temenos/azure-blob`:** Shared Key (`AZURE_STORAGE_ACCOUNT`, `AZURE_STORAGE_KEY`) and service SAS for links, version `2022-11-02`. Azurite checks both signatures, so they are proven against Microsoft's own server code. `presignUpload` returns only a `url`: Azure needs the header `x-ms-blob-type: BlockBlob` on the `PUT`, and the contract's `fields` means POST form fields, so the requirement is documented, not smuggled into `fields`. The container must exist (created by the user or infrastructure). Azurite words its auth error `AuthorizationFailure`; Azure documents `AuthenticationFailed`: the code is passed through as the server sends it.
- Not done: Entra ID / managed identity for Azure and GCS signing via IAM (both would remove the need for long-lived keys); resumable or block uploads for very large files (a single request is limited by memory, up to 5000 MiB on Azure); real accounts.

### ADR-079 progress: SQS and RabbitMQ (2026-12-13)
Owner decisions: (1) `QueueProvider.schedule` becomes **optional**: a provider with no scheduler leaves it out and core keeps its timer plus database lock for `cron()` (DESIGN §Queue and cron updated; BullMQ and pg-boss unchanged; `FakeQueue` keeps a required `schedule`); (2) `cancel` **throws** a clear error on both brokers; (3) RabbitMQ delay by **tiered wait queues**. The Queue contract suite got `features: { cancel: false }`, which asserts `cancel` rejects instead of testing removal.
- **`@temenos/sqs`** (`@aws-sdk/client-sqs` 3.1189, credentials from the SDK's usual chain). One queue per job (`<prefix><job>`, name sanitised, created on first use unless `create: false`). Attempts, `due` and `retry` live in the message body, not in SQS's receive count (which also counts redeliveries and would shorten the retry budget). A wait over 900 s (SQS's delay limit) is sent again each time the message arrives before its `due`; a failed job is sent again with its backoff; exhausted jobs are logged and dropped, with a dead-letter queue (`maxReceiveCount`) recommended to keep them. At-least-once: a handler longer than `visibilityTimeout` runs again.
- **`@temenos/rabbitmq`** (amqplib 2.4.4, which ships its types and has connection recovery: topology and consumers are rebuilt in its `setup` after each reconnect; checked by restarting the broker mid-run). Delay: wait queues of 1 s, 5 s, 30 s, 2 min, 10 min, 1 h, 6 h and 24 h, each with a TTL and dead-lettering to a router queue; the router sends a due message to its job queue or back into the longest tier that fits. Accurate to about a second. A message a retry could not republish is requeued; exhausted jobs are `nack`ed without requeue so a dead-letter exchange on the queue receives them. The initial connection gives up after four retries (so a wrong URL fails the start), later losses retry forever.
- Not done: FIFO queues and ordering (SQS), quorum queues and publisher-side batching (RabbitMQ), key de-duplication (BullMQ ignores a repeated `key`; these ignore the key), real AWS and a clustered RabbitMQ.

### ADR-079 progress: Memcached and Cloudflare KV (2026-12-13)
No change to the Cache contract.
- **`@temenos/memcached`** uses `memjs` 1.3 (types read; works under Bun; the other npm clients are older and unmaintained). Values are JSON in an envelope `{ v, e }` with an exact expiry checked on read, because Memcached expires in whole seconds (a 0.3 s `ttl` must hold); the server expiry is `ceil(ttl)` and only frees memory. Counters are raw numbers made with `increment(key, 1, { initial: 1, expires })`: atomic, created on the first hit with its expiry, later hits do not extend it, so rate limits, idempotency and webhook replay hold across instances. Keys are URI-encoded (Memcached forbids spaces and over 250 bytes) and hashed with SHA-256 when long. Risk: `memjs` speaks the binary protocol, which Memcached has deprecated but still ships in 1.6. Tests run against `memcached:1.6` in `docker-compose.yml` (port 11219) and the Cache contract suite.
- **`@temenos/cloudflare-kv`** talks to the REST API (`PUT/GET/DELETE …/storage/kv/namespaces/{id}/values/{key}`, Bearer token) with `fetch`; read from Cloudflare's documentation. Same `{ v, e }` envelope: KV's `expiration_ttl` has a 60 second minimum, so a shorter `ttl` is enforced on read. A 404 on read or delete is a miss (the documentation does not state the status, so this is an assumption to confirm with a real account). **No `increment`**: KV has no atomic operation and says so. The core therefore keeps per-instance counters (with the production warning), and `tmn doctor` `shared-state` warns that the counters are not shared. Eventual consistency (a minute or more) and one write per second per key are documented as limits.
- Tests for KV run against a stand-in server written from the documentation: it proves the requests have the documented shape, not that Cloudflare accepts them. Real Cloudflare is not tested.
- `tmn add memcached|cloudflare-kv`; doctor recognises Memcached as shared state. Not done: Memcached over TLS, `tmn new --cache memcached`.
- Memcached's clock ticks once a second, so a counter window can end up to a second early (a rate limit window is at worst 1 s shorter). The shared contract test now uses a 3 s window so it holds for such stores.

### ADR-079 progress: OAuth sign-in and API keys (2026-12-13)
Owner chose: signed-cookie session (stateless), the app's `onLogin(profile)` makes the user, API keys through `tmn add` with a table, and two packages. No change to the Auth contract.
- **`@temenos/oauth`.** Authorization-code flow read from Google's and GitHub's documentation. Google: `accounts.google.com/o/oauth2/v2/auth`, `oauth2.googleapis.com/token`, `openidconnect.googleapis.com/v1/userinfo`, scopes `openid email profile`; its web-server guide documents no PKCE, so none is sent (state and the client secret protect the exchange; the discovery document does list `S256`, which could be turned on later). GitHub: `github.com/login/oauth/authorize` and `/access_token` with `Accept: application/json`, PKCE (`S256`, documented), `/user` and `/user/emails` (primary verified address; `user:email` scope). GitHub's docs do not say what a bad code returns, so the exchange treats a non-2xx **or** a 200 with an `error` field as failure. State and the PKCE verifier live in a 10-minute signed cookie scoped to `/auth`, so nothing is stored server-side. The session cookie is `base64url(json).hmac-sha256` with the user and an expiry; compared in constant time. Login redirects only to local paths (`/x`, never `//host` or `/\host`). Limits: not revocable before expiry (change `SESSION_SECRET`); the user object travels in the cookie (4 KB), so keep it small; no tokens are kept, so the plugin cannot call the provider later; the cookie flow makes CSRF checks apply to `POST /auth/logout` and every unsafe route (verified in a test). Real Google and GitHub are not tested; the tests use stand-in providers.
- **`@temenos/api-keys`.** The package has no storage: `find(hash)` is the app's, so it needs no per-dialect code. `tmn add api-keys` scaffolds `src/auth/api-keys.schema.ts` (Postgres, MySQL, SQLite variants; exported from `src/database/schema.ts`) and `src/auth/api-keys.ts` (`createApiKey` returns the key once, `revokeApiKey`, `findApiKey` with a throttled `lastUsedAt` update). Key: `tmn_` + 32 random bytes (base64url), stored as SHA-256 hex: a salted slow hash is for low-entropy passwords, and a lookup by hash needs a deterministic one. A key without the prefix is refused with no database read; a lookup that throws logs nobody in. The scaffold is proven by type-checking on Postgres and SQLite and by a SQLite run (migrate, create, authenticate, revoke, expire). MySQL is generated but not type-checked in the CLI test (the scaffold has no `mysql2`).
- **One Auth provider per app,** so OAuth (browsers) and API keys (machines) cannot be installed together. Documented; a combined provider would need a design decision (provider composition) and is not done. Not done: `tmn new --auth oauth|api-keys`, API keys for Mongo, scopes beyond `role`, more OAuth providers (Microsoft, Apple), account linking.

## ADR-080: `Tracing` contract (2026-12-13)
- Status: accepted. The owner approved a new core contract (not a plugin-only request span) and a bundled SDK on 2026-12-13. Part of ADR-079's OpenTelemetry item.
- Why a contract: spans for outgoing `http`, `transaction()` and jobs, and passing `traceparent` on, need core to call out; a plugin alone can only see requests. Same shape as `ErrorTracker`: optional, one provider, no provider means no work (`traced()` runs the function directly).
- **Contract (public API, DESIGN §3, §14):** `Tracing`, `TracingProvider { startRequest(name, { headers, kind?, attributes? }), span(name, options, fn), inject(headers), active() }`, `TraceSpan { setAttribute, recordError, rename, end({ failed }) }`, `SpanOptions`, `SpanKind`, `SpanAttributes`. `startRequest` makes the span current for the rest of the request (the same way the request context is entered); `span` runs a function with the span current and ends it, recording a throw.
- **Where core calls it:** `src/elysia/tracing.ts` (server span in `onTransform`, so after plugins started and with the route known; ended in `onAfterResponse` with the status; `reportError` records unexpected errors on it through a per-request span map, because the app's error handler answers before a later `onError` hook runs); `http` (a client span per try, `traceparent` injected inside it; the URL attribute has no query); `transaction()` (`db.transaction`, nested ones inside); `runJob` (`job <name>`, a consumer span); the logger adds `traceId`/`spanId` from `active()`.
- **`@temenos/opentelemetry`** uses `@opentelemetry/sdk-trace` 3.1.2, `exporter-trace-otlp-http` 0.302.0, `resources` 3.1.2, `core` 3.1.2 and `api` 1.10 (read from the installed types; `sdk-trace-base` 2.x is a compatibility layer whose peer range excludes api 1.10, so it is not used). The plugin does not register a global tracer provider or context manager: it keeps its own `AsyncLocalStorage` of the OpenTelemetry context and a `W3CTraceContextPropagator`, so it coexists with an SDK the app already runs. `ParentBasedSampler(TraceIdRatioBased(rate))`; batched export (`BatchSpanProcessor`), or immediate when the app passes its own `exporter`; shutdown on stop flushes. No endpoint configured: it warns and uses `localhost:4318`.
- **Verified:** with a real OTLP exporter against a local collector (path, headers, JSON body with the resource and the span); trace continuation from `traceparent`; the callee receives a `traceparent` whose parent is the client span. **Not verified:** a real backend (Jaeger, Tempo, Honeycomb), protobuf encoding (the exporter sends JSON), high-load overhead.
- **Limits:** a job does not continue the trace of the request that queued it (that needs the trace context in the job payload: a queue-contract change); mail, SMS, storage, cache and listeners are not spans; no metrics or logs signals (the `/metrics` route stays Prometheus); a span of a request cut short by the 408 timer is ended when Elysia reports the response, which may be late.
- Resolves audit item O5: the http client forwards `x-request-id` (checked in `src/http/index.ts`) and now `traceparent`.

## ADR-081: `Search` contract and `search` service (2026-12-13)
- Status: accepted. The owner chose the shape on 2026-12-13: `defineIndex` plus `search.query/upsert/remove`, and `indexOn`/`removeOn` helpers over event listeners. Part of ADR-079.
- **Public API (DESIGN §3, §14):** `defineIndex(name, fields, { sortable })`, `search` (`query`, `upsert`, `remove`), `indexOn`, `removeOn`, `Search`, and the types `SearchProvider`, `SearchDocument`, `SearchRequest`, `SearchResponse`, `IndexDefinition`, `IndexFieldType`, `FilterValue`, `SearchQuery`, `SearchResult`, `IndexOptions`. The in-memory provider (`memorySearch`) is used with no plugin and is not exported from the package root.
- **One portable query language** so app code does not depend on the engine: field types `text` (searched), `keyword` (exact, filterable, facetable), `number` (range, sort), `boolean`; `filter` is a map ANDed together, a value matches equal, a list matches any, `{ gt, gte, lt, lte }` is a range on numbers; `sort: 'field'` or `'-field'`; `page` (1-based) and `limit` (1 to 100) so `total` is exact on both engines; `facets` over `keyword` fields, counted over the filtered results. The facade validates a query against the index (filtering a `text` field, sorting an unsorted one, an unknown facet) before it reaches a provider, and throws `TemenosConfigError`: these are programmer errors, and the same query then means the same on every provider. Document ids are limited to letters, digits, `-` and `_` (up to 200): the intersection of what Meilisearch and Typesense accept.
- **Index creation is lazy and idempotent:** the first call of a process for an index runs `ensureIndex` (memoised per provider and index, concurrent callers share it, a failure is retried). No startup registration, so a definition can live anywhere.
- **Feeding from events (the outbox):** `indexOn`/`removeOn` are `on()` listeners with a stable name (`search-index:<index>:<event>`), so they inherit the events engine: stored with the data inside `transaction()`, delivered after commit, dropped on rollback, retried per listener, at least once. A write is an upsert, so repeats are harmless. The mapper may return `null` to skip.
- **`@temenos/meilisearch`** (REST, no SDK; checked against Meilisearch's documentation and the running server): writes are background tasks (`202` with `taskUid`), so each write polls `GET /tasks/{uid}` until `succeeded` (default `wait: true`, so an indexed document is findable when `upsert` resolves; `wait: false` returns at once). Index creation tolerates `index_already_exists` (the failure is on the task, not the `POST`). Settings (`searchableAttributes`, `filterableAttributes`, `sortableAttributes`) are patched on every start. Search uses `page`/`hitsPerPage`, which gives an exact `totalHits`. Filter language: `field = "x"`, `field IN [..]`, `>=`; facet counts come from `facetDistribution` (over the filtered results). Primary key `id`. A wrong key answers 403 here (the documentation only states 401 for a missing header).
- **`@temenos/typesense`** (REST, no SDK; checked against 30.2 and the running server): collection from the definition (`text` and `keyword` as `string`, `number` as `float`, `boolean` as `bool`; every field `optional`; `keyword` has `facet`, sortable strings `sort`); import with `action=upsert` (JSONL; the answer is one line per document and is always HTTP 200, so every line is read); delete by `filter_by=id:=[..]`; search with `filter_by` where strings are backtick-quoted so commas, spaces and `&&` in a value are literal (tested); `found` is the total; `facet_counts` become the facet map. A missing collection is 404 and a duplicate is 409 (observed; the documentation does not state it): creation tolerates 409. A field added to a definition is added with `PATCH`; changing or removing one is a Typesense limit.
- **Verified:** both providers pass the shared `searchContract` suite (the same suite the memory provider passes) against real servers (`docker-compose.yml`: `getmeili/meilisearch`, `typesense/typesense:30.2`), plus their own tests (settings, schema, odd filter values, error mapping, wrong key). **Not verified:** Meilisearch Cloud and Typesense Cloud, clusters, large bulk loads, typo tolerance parity (the memory provider has none).
- **Not done:** `tmn search reindex` (rebuild an index from your data; the owner did not choose it), highlights and snippets, synonyms and typo settings, geo search, multi-index search, per-user API keys (tenant tokens), a test-app `t.search` handle, a `tmn doctor` check that an app using `indexOn` has a real provider (it warns per instance in production, as the cache does).

## ADR-082: `Payments` contract and `payments` service (2026-12-13)
- Status: accepted. The owner chose on 2026-12-13: hosted checkout (`payments.checkout/get/refund`), a plugin webhook route that emits typed events, and no stored payments (the provider is the source of truth). Part of ADR-079.
- **Public API (DESIGN §3, §14):** `payments` (`checkout`, `get`, `refund`), `Payments`, `PaymentsProvider`, the types `CheckoutRequest`, `Checkout`, `Payment`, `PaymentState`, `Refund`, and the events `PaymentSucceeded`, `PaymentFailed`, `PaymentRefunded`. `checkout({ amount, currency, reference, description?, customerEmail?, successUrl, cancelUrl })` takes minor units and returns `{ id, url }`; the id (Stripe `cs_`, Razorpay `plink_`) is the `paymentId` of every event and what `get`/`refund` take. Inputs are checked in core before any call (whole positive amount, upper-case currency, reference 1 to 40 characters of `A-Za-z0-9_.:-`, http(s) URLs); there is no in-memory provider (a fake payment would hide a missing setup), so with none installed the call throws a `TemenosConfigError` that names `tmn add stripe|razorpay`. Tests replace the provider with `testApp`'s overrides.
- **Events carry `{ paymentId, reference, amount, currency }`;** `PaymentFailed` adds `reason` (`failed`, `expired`, `cancelled`), a small extension of the approved shape because the three endings need telling apart. They are delivered through the events engine (at least once), so handlers must be idempotent.
- **`@temenos/stripe`** (REST, no SDK, form-encoded, `Authorization: Bearer`; checked against Stripe's API reference 2026-12-13): `POST /v1/checkout/sessions` with `mode=payment`, one inline `price_data` line item, `client_reference_id`; `GET /v1/checkout/sessions/{id}`; refund through `POST /v1/refunds` with the session's `payment_intent` (a session that is not paid is refused before the call). Webhook, verified by `verifyWebhook('stripe')` (the signature has no event id, so a retry has a new signature): `checkout.session.completed` emits Succeeded only when `payment_status` is `paid` (a delayed method completes unpaid and `async_payment_succeeded` follows), `async_payment_failed` and `expired` emit Failed, `refund.created` (not `failed`) emits Refunded after finding the session with `GET /v1/checkout/sessions?payment_intent=` because a refund names no session. Each Stripe event id is counted once with `cache.increment` (shared when the app has a shared cache, else per process); a handler that fails releases the id so Stripe's retry runs. Other events are acknowledged and ignored. The endpoint must be subscribed to those five events.
- **`@temenos/razorpay`** (REST, no SDK, JSON, Basic auth; checked against Razorpay's docs): `POST /v1/payment_links` with `reference_id` (so a reference is used once per link: a second checkout for the same thing needs a new reference), `callback_url` = `successUrl` with `callback_method: get`; there is no cancel page, so `cancelUrl` is unused; `GET /v1/payment_links/{id}`; refund through `POST /v1/payments/{payment_id}/refund` using the link's captured payment. Webhook, verified by `verifyWebhook('razorpay')` (replay protection on `x-razorpay-event-id`, so a repeated delivery is refused with 401 and the payment is not emitted twice): `payment_link.paid` emits Succeeded, `expired`/`cancelled` emit Failed, `refund.processed` emits Refunded after `GET /v1/payment_links?payment_id=` finds the link. `payment.failed` is not used: a declined attempt leaves the link open for a retry and the event names no link.
- **Verified:** request shapes and webhook payloads against the providers' documentation, and every behaviour against stand-in servers written from it (14 and 15 tests, incl. forged and stale signatures, duplicates, ignored events, failing lookup then retry). **Not verified:** a real Stripe or Razorpay account, test-mode keys, live signatures from a real dashboard, Stripe's error body wrapper (read `{ error: { message, code } }` from the docs' attribute list, which does not show the wrapper), Razorpay's error status for an unknown link (400 with 'does not exist' is treated as unknown; 404 too).
- **Not done:** subscriptions and invoices, saved cards and customers, choosing payment methods, partial or multiple payments on one Razorpay link, Razorpay Orders with Checkout.js, payouts, disputes, a `t.payments` test handle, a shared `paymentsContract` suite (no provider-neutral server exists to run it against).

## ADR-083: `Flags` contract and feature flags (2026-12-13)
- Status: accepted. The owner chose on 2026-12-13: `defineFlag` + `flags.enabled/value`, a contract with an environment provider in core (no plugin needed) and a memory provider for tests, targeting of on/off plus per-user percentage rollout. Part of ADR-079's framework features.
- **Public API (DESIGN §3, §14):** `defineFlag(name, { default })`, `flags` (`enabled`, `value`), `Flags`, `FlagsProvider { evaluate(name, context) }`, `FlagContext { userId?, tenantId?, attributes? }`, `FlagValue`, `FlagDefinition`; `memoryFlags` is in `temenos/testing`, `envFlags` is internal. The flag's type is the type of its default (boolean, number, string); `enabled` accepts only boolean flags.
- **Failure is the default:** the provider returns `undefined` for an unknown flag, and an exception or a value of the wrong type is logged once and answered with the default, so a flag service outage cannot take requests down (unlike `search.query`, there is always a sensible answer). Evaluation is async so providers can be remote; there is no caching in core (a plugin caches if its service needs it).
- **Context is filled from the request** (`currentUser().id`, current tenant) unless given, so flags work in services and jobs; outside a request the environment provider still answers.
- **Environment provider:** `FLAG_<NAME>` (upper case, `-` and `.` as `_`); `true|on|1`, `false|off|0`, `N%`, else a number or string. Percentage uses SHA-256 of `name:userId` mapped to 0-99.99, compared with `<`: stable per person and flag, and nested (everyone in 10% is in 40%). No user (and no tenant) means off. More than 100% is treated as unknown.
- **Verified:** 15 tests (parsing, rollout stability and share over 2000 ids, provider precedence, context, wrong type, throwing provider, memory provider). **Not verified:** a hosted provider (none built).
- **Not done:** a flag provider plugin (Unleash, Flagsmith, GrowthBook, a table through `tmn add`), a `flag` route option, attribute rules in the environment provider, an admin or audit view, flag expiry reminders.

## ADR-084: `Realtime` contract and Server-Sent Events (2026-12-13)
- Status: accepted. The owner chose on 2026-12-13: SSE only (no WebSocket), channels with `defineChannel` + `realtime.publish`, and a contract with an in-process provider in core (no Redis provider in this task). Part of ADR-079's framework features.
- **Public API (DESIGN §3, §14):** `defineChannel(name, schema)`, `realtime` (`publish(channel, data, { to })`, `stream(channel, request, { heartbeat })`), `Realtime`, `RealtimeProvider { publish(message), subscribe(channel, handler) }`, `RealtimeMessage { id, channel, data, to? }`, `ChannelDefinition`, `PublishOptions`, `StreamOptions`. `memoryRealtime` is internal (the default per app, with the per-instance production warning like the cache and search).
- **Why SSE only:** one-way push covers notifications and progress, reuses the request pipeline (login, roles, CSRF, rate limits, tenant, tracing, logging) unchanged because the stream is an ordinary route returning a `Response`, and needs no second auth path. A WebSocket would need an upgrade path outside `routes()`, per-message validation and limits; not done.
- **Behaviour:** `stream()` subscribes before it answers (a message published right after the response headers is not lost), sends `retry: 3000`, then `id`/`event`/`data` frames, a `: keep-alive` comment every 15 s, and ends on client abort (via `request.signal`) or at shutdown (`closeStreams` runs first in `shutdown()`, because `server.stop()` otherwise waits for open streams until the time limit). The subscriber's `userId` and tenant are captured when the stream opens; a message with `to` is filtered per stream. A stream with more than 256 unread chunks is closed with a warning. The route's 30 s timeout does not apply: the handler returns the `Response` at once.
- **Limits (documented):** no replay or `Last-Event-ID`; messages are at most once; one instance unless a provider is installed; untargeted messages reach every listener of the channel including other tenants (so tenant apps send with `to.tenantId`); `EventSource` cannot set headers, so token auth needs cookies.
- **Verified:** 9 tests (framing, user and tenant targeting, keep-alive, installed provider subscribed before the response and unsubscribed on close, abort, shutdown over a real server in under 3 s, schema check). **Not verified:** browsers and proxies in front of a real deployment, thousands of concurrent streams.
- **Not done:** WebSocket, a Redis provider (would live in `@temenos/redis`), replay, a `t.realtime` test handle, per-user connection limits.

## ADR-085: Translated error messages, `createApp({ i18n })` (2026-12-13)
- Status: accepted. The owner chose on 2026-12-13: a catalog keyed by error code (no changes at throw sites), `Accept-Language` with an optional resolver, error responses only (no public `translate()` yet). Part of ADR-079's framework features.
- **Public API (DESIGN §3, §9):** one option, `createApp({ i18n: { default, locales, resolve? } })`, and the type `I18nOptions`. No new runtime exports.
- **Where it applies:** the single place that builds error bodies (`errorResponse`) and the 408 timeout answer, which has its own builder. A per-request translator is put in the request context by an `onRequest` hook (it reads the user lazily, so `resolve` sees the logged-in user). Lookup order: chosen language's catalog by `code`, the default language's catalog, then the message as written. Placeholders `{name}` come from `details` when it is a plain object and the value is a string, number or boolean. `Content-Language` is set and `Vary: Accept-Language` added to any existing `Vary`.
- **Matching:** `Accept-Language` is sorted by q (ties by order, `q=0` and `*` dropped); a tag matches a supported language exactly, then by dropping subtags (`hi-IN` to `hi`), case-insensitively. A throwing `resolve` is ignored. Options are validated at startup (`TemenosConfigError`).
- **Verified:** 11 tests (parsing, placeholders, fallbacks, validation and route-not-found answers, resolver, 408, unchanged app without i18n, bad options). **Not verified:** non-Latin catalogs in a real client beyond Hindi in the tests, caches in front of the API honouring `Vary`.
- **Not done:** a public `translate(code, params, locale)` for mail and jobs, translating validation field messages (TypeBox patterns), built-in translations of the framework's own messages, `Content-Language` on success responses, pluralisation or formatting rules.

## ADR-086: Phase 7b exit: what `tmn new` and `tmn doctor` know (2026-12-13)
- Status: accepted. Phase 7b's exit asked that `tmn new` and `tmn doctor` know every provider. The owner chose on 2026-12-13: close the gap for choices with one clear answer, and leave the rest to `tmn add`.
- **`tmn new`** offers `--auth oauth|api-keys` (api-keys needs a database), `--cache memcached` and `--mail smtp` in addition to what it had. The app template has no branch for them: after the files are written the same code `tmn add` uses wires them (`addPluginToNewApp`), with the settings of a new app given directly because the app's packages are not installed yet (loading its `temenos.config.ts` would fail). It then prints that every other provider (storage, search, payments, tracing, Prisma, Kysely, MongoDB, other queues) is `tmn add <plugin>`. The AI kit's detected stack names the new choices.
- **`tmn doctor`** gains `providers`: scans non-test sources that import from `temenos` for `payments.checkout|get|refund` (error without `@temenos/stripe` or `@temenos/razorpay`: there is no stand-in), `search.query|upsert|remove`, `indexOn` and `removeOn` (warning without Meilisearch or Typesense: memory only), and `realtime.publish|stream` (warning: in-process delivery, one instance). It reads `package.json`, not the `.use()` calls, so a package installed but not wired is not noticed. `shared-state` already knew Redis, Memcached and Cloudflare KV.
- **DESIGN** fixed: §11 lists all database providers (it said Prisma and Kysely were planned), the i18n note moved from §11 to §9, §21 describes `tmn new` and `tmn doctor`.
- **Not done:** `tmn new --database prisma|kysely|mongodb`, storage, queue (sqs, rabbitmq), search, payments or tracing choices in `tmn new`; a doctor check that a plugin is wired in `app.ts`.

## ADR-087: Docs site on VitePress (2026-12-13)
- Status: accepted. The owner chose VitePress, build only (no host or domain yet) and a working site with the existing guides, the API reference and `llms.txt` as this task's scope.
- **Generator:** VitePress 1.6.4 (checked on npm 2026-12-13; Starlight and Fumadocs were the alternatives). Needs the Bun runtime to run (`bun --bun vitepress`; there is no Node here). Local search, dark mode, Shiki, static output, dead links fail the build. The theme is the default theme with its tokens and a few rules overridden (`.vitepress/theme/custom.css`), fonts self-hosted through `@fontsource-variable` (no third-party requests, no tracking).
- **Includes:** a markdown-it rule fills a fenced block written ``ts include=snippets/x.ts#region`` from the real file, using the same `region()` as the `llms.txt` generator, so the site and `llms-full.txt` show identical code. `after-build.ts` fails the build if one stayed unresolved.
- **API reference:** TypeDoc 0.28.20 with `typedoc-plugin-markdown` and `typedoc-vitepress-theme`, run by `docs/scripts/generate.ts` from `tools/typedoc`, which pins TypeScript 6.0.3: TypeDoc supports up to 6.0 and TypeScript 7 (used everywhere else) has no JavaScript compiler API, so it fails to load. One module per entry point (`temenos`, `temenos/schemas`, `@temenos/stripe`, `@temenos/drizzle/mysql`, ...): the script writes a re-export file per entry so modules get those names. 437 pages, about 120 MB of static output.
- **Generated pages** (from the code, not committed): CLI (from the command definitions), defaults (`resolveConfig({})`), environment variables and official plugins (from the `tmn add` specs), error codes (statuses from `REASON_PHRASES`, other codes found by scanning sources: a code only mentioned in a computed way is missed).
- **CI:** a `docs` job builds the site and uploads `docs/.vitepress/dist` as an artifact. No deploy.
- **Not done:** the pages listed in PROGRESS (tutorial, concepts, per-plugin pages, deployment, upgrading, recipes, FAQ, changelog), the response block component and page chips, a version switcher, a visual review in a browser (the build and the HTML were checked, nobody looked at the pages), hosting and domain.
- **Update 2026-12-13:** the missing pages were written (get started, concepts, one per plugin, authorization, deployment, upgrading, FAQ, recipes, route options, generated MCP tools and changelog). Site features: the response block is applied by a markdown-it fence rule to any JSON body with `statusCode` and `error`; `after-build.ts` writes each guide's markdown (snippets inlined) beside its page for the "Copy page for AI" button. The version switcher waits for a second release.
- **Update 2026-12-13 (browser review):** the theme needs three markdown rules of our own (`.vitepress/markdown.ts`, tested): page chips under the lead (replaces the `doc-before` slot, so they are no longer above the title), `v-pre` on inline code (Vue otherwise evaluates `{{…}}` there), and a scrolling box around tables. Code panels use our own Shiki theme with the site design's colours. TypeDoc's "Defined in" link text is rewritten after generation (`displayBasePath` would also rename the modules).
- **Update 2026-12-13 (redesign, asked for by the owner):** the home page, the plugin catalog, plugin pages, reference pages, header, sidebar and search were redesigned (`site-design.md` describes them). Still the default theme underneath, with our own Vue components and CSS; shadcn/ui was offered and not used (it is React, the site is Vue). The catalog, plugin pages and sidebar read `PLUGINS`, the list `tmn add` uses, so they cannot drift; the request explorer's answers are replayed by a test.

## ADR-088: Preparing the first release (2026-12-14)
- Status: proposed. Nothing is published; the open questions below are the owner's.
- **Package metadata:** every published package has `keywords`, `repository` (with `directory`), `bugs`, `publishConfig.access: public` and ships `CHANGELOG.md` (npm does not add it). `test/release-metadata.test.ts` holds this. `homepage` and `author` are unset: no docs host yet, and the name to publish under is the owner's.
- **Provenance** is left out of `publishConfig`: the GitHub repository is private, and npm provenance needs a public one.
- **Versioning:** `changeset version` gives `0.1.0` for all 29 packages, plugins peering on `temenos@^0.1.0`. A prerelease number (`0.1.0-next.0`, changesets pre mode) is a different choice from publishing `0.1.0` under the `next` tag; the latter is what was rehearsed.
- **Rehearsed in a throwaway clone:** version, build, `npm pack` of all 29, contents checked, the checklist's scratch app (database, tests, doctor, compiled binary), and all 29 installed together with every entry point imported and type-checked.
- **The `@temenos` scope is not ours** (2026-12-14, `npm org ls temenos` from the owner's login): its only member is `temenos`, which reads as another person's user account, so the plugins cannot be published under it unless the owner also holds that account. `@temenosjs` (the GitHub organisation's name) was not found on npm. A new scope renames every plugin import and needs the owner's approval. The unscoped `temenos` name has no package.
- **Open:** the scope; 2FA (off on the publishing account); whether the repository goes public; no release workflow yet; whether the first changelog keeps the development changesets or says "first release".

## ADR-089: Official plugins are `@temenosjs/*` (2026-12-14)
- Status: accepted (the owner's decision, 2026-12-14).
- **Why:** the `@temenos` scope on npm belongs to another account (ADR-088), so nothing can be published under it. `temenosjs` is the GitHub organisation's name and no such scope was found on npm.
- **Change:** the 28 official plugins are `@temenosjs/<name>`: package names, imports, `tmn add`/`new`/`doctor`/`upgrade`, plugin skills discovery, changesets, docs and the AI kit. The core stays `temenos`, community plugins stay `temenos-plugin-*`, the folders do not move. Nothing had been published, so there is no upgrade path to provide.
- **Earlier records** (this file, PROGRESS, AUDIT) keep the old names: they are what was true then.
- **Still needed:** the owner creates the `temenosjs` organisation on npm. Until then the name is not reserved.

## ADR-090: The first release is published by a manual GitHub Actions workflow (2026-12-14)
- Status: accepted (the owner took the recommendations: `0.1.0` under `next`, public repository, one "first release" note).
- **Workflow:** `.github/workflows/release.yml`, `workflow_dispatch` only, on `main`; CI's gates, then `changeset publish --tag next`, then the tags are pushed. A test holds those properties.
- **Auth:** npm requires 2FA or a granular access token with "bypass 2FA" to publish (npm docs, checked 2026-12-14); CI uses such a token in the `NPM_TOKEN` secret. **Provenance** needs a supported cloud CI, so a publish from a laptop would have none.
- **Later:** npm trusted publishing (OIDC) replaces the token once the packages exist; it is configured per package.
- **Changelog:** the 117 development changesets became one; git history keeps them. The docs changelog page now also reads the core's `CHANGELOG.md`.

## ADR-091: `tmn new` writes a Dockerfile (2026-12-14)
- Status: accepted. Closes AUDIT O3. No public API change: no new flag, two more files in every new app (the audit's "always-on Dockerfile" option, so there is nothing to choose and nothing to forget).
- **Image:** `oven/bun:1.4-slim` (Debian; checked on Docker Hub 2026-12-14, Bun 1.4.5 inside, a `bun` user with uid 1000). Three stages: `build` (every dependency, `bun run tmn build`), `deps` (`bun install --frozen-lockfile --production`), and the final image with both plus the sources, `NODE_ENV=production`, `USER bun`, `EXPOSE 3000`, `CMD ["bun", "dist/main.js"]`. The sources stay so `bun run tmn db migrate` works in a one-off container (it reads `drizzle.config.ts` and the migrations).
- **Health:** `HEALTHCHECK` runs `bun -e` with `fetch('/health')` (slim has no curl), on `PORT` or 3000.
- **Shutdown:** exec-form `CMD`, so bun is PID 1 and gets `SIGTERM`; the guide says to give `docker stop --time 35` because Docker's default wait (10 s) is shorter than the app's 30 s.
- **SQLite:** `/app/data` is created, owned by `bun` and declared a `VOLUME`; the database file goes there.
- **2026-12-20:** the image moved to `oven/bun:1.5-slim` (Bun 1.5.0 inside, checked on Docker Hub; the full suite and the packed-app e2e pass on 1.5.0). `engines.bun` stays `>=1.2`.
- **Lockfile:** the build uses `--frozen-lockfile`, so a new app must run `bun install` and commit `bun.lock` before `docker build`. Said in the Dockerfile, the README and the guide.
- **Template file:** `_dockerignore` becomes `.dockerignore`, like `_gitignore`.
- **Tested:** `test/cli-new.test.ts` checks what each database choice writes; `scripts/docker-smoke.sh` (`bun run docker:smoke`, in CI) packs the packages, writes a SQLite app, adds a resource and its migration, builds the image, migrates inside it, waits for the image's own `HEALTHCHECK`, checks `/ready` and the `bun` user, then `docker stop` and expects exit code 0. Its one change to the generated file is a `COPY vendor vendor` so the unpublished packages install from tarballs.
- **Not done:** platform configs (Fly, Render, Kubernetes), a `distroless` or `--binary` variant, a CI file in new apps.

## ADR-092: Microservices support (1.x) (2026-12-14)
- Status: accepted (owner, 2026-12-15: "go with those"). M0 spikes ran early as research (ADR-097 to ADR-103); M1 onward starts only after `temenos@1.0.0` is published.
- **Design:** `design/MICROSERVICES.md`, an additive extension of DESIGN.md for systems of several Temenos services. No 1.0 API changes signature. Phases M0–M7 are in PROGRESS.md.
- **Principles (§1):** modular monolith first, with `tmn extract` to move a module out when there is a reason; a service is a normal Temenos app (same 4-file modules, `routes`, `errors`, `emit`, `on`, `job`); same code, different transport (`emit`/`on` in-process in a monolith, over a broker between services); typed across boundaries (Eden for HTTP, a shared contracts package for events and commands, breaking changes caught in CI); reliable by default (outbox, inbox, retries with backoff, DLQ, timeouts, circuit breakers, trace propagation, no configuration); everything as plugins and CLI, core gains only small additive APIs; no platform lock-in (Compose, VMs or Kubernetes, no mesh).
- **API additions (§16), all additive:**
  - `temenos`: `event(..., { version })`; `command`, `send`, `handle`; `defineSaga`; `readModel`.
  - `temenos/services`: `service<App>(name)` (location from env/workspace, timeout, retries, circuit breaker, bulkhead, service token, propagation).
  - `temenos/workspace`: `defineWorkspace`.
  - `temenos/testing`: `testSystem`, broker/service/saga fakes, fault helpers, broker contract suite.
  - Contracts: `Broker`, `Tracer`.
  - Plugins: new `@temenosjs/broker-postgres`, `@temenosjs/nats`, `@temenosjs/gateway`, later `@temenosjs/kafka`; extended `@temenosjs/opentelemetry`, later `@temenosjs/rabbitmq`.
  - `emit`, `on`, `job`, `queue`, `routes`, `errors` keep their 1.0 signatures. CLI additions are in §15.
- **Reconciled with the repository (owner asked, 2026-12-14; the design file is updated):**
  - Plugin names use the `@temenosjs/*` scope (ADR-089), not `@temenos/*`.
  - Tracing reuses `@temenosjs/opentelemetry`: it gains the `Tracer` contract and broker message spans instead of a new `otel` package.
  - The later RabbitMQ broker extends `@temenosjs/rabbitmq` (today a `Queue` provider) to implement `Broker` too, instead of a second package.
  - No devtools plugin exists, so the devtools tabs are dropped from 1.x (M6 is now "Gateway and testing") and a devtools UI is listed as out of scope; `tmn dlq`, `tmn sagas`, `/metrics` and the local tracing UI cover inspection.
- **Owner decisions (§19), answered 2026-12-15:**
  1. First production broker: NATS JetStream.
  2. The gateway plugin ships later, not in the first microservices release.
  3. Compose only in M7; the Kubernetes generator comes in a later 1.x.
  4. Default numbers kept: HTTP call timeout 3 s, bulkhead 100 concurrent calls per target, 5 message retries with exponential backoff before the DLQ, Postgres broker retention 7 days.
- **Out of scope (§17):** service mesh, discovery systems, an event-sourcing framework, 2PC, gRPC, a deploy tool, GraphQL federation, a devtools UI.

## ADR-093: `describeEnv()` for tools (2026-12-14)
- Status: accepted (the owner asked for the smallest addition and then said to build and publish devtools, 2026-12-14). Lands before the 1.0 freeze, in `temenos` 0.2.0. Report: `design/DEVTOOLS.md` §2.1, §3.1.
- **Problem:** a tool cannot list the app's environment. The app's `defineEnv` schema is unreachable, `getEnvMeta` is internal and has only `{ name, secret }`, nothing records type, default, owner or source, and an invalid environment makes `defineEnv` exit, so the inspect worker dies before it can say what is wrong.
- **Decision:** `temenos/cli` exports `describeEnv(cwd, { values? })` → `{ variables: EnvVariableInfo[], files, loaded, error? }`. Each variable has `name`, `owner` (`'app'` or the plugin's name), `type`, `schema` (JSON), `default` (hidden for secrets), `required`, `secret`, `set`, `value` (never for secrets), `source` (`environment`, a dotenv file name, `default`, `unset`), `valid`, `problem`.
- **How:** the inspect worker gets a collect mode; in it `defineEnv` records every variable with its owner and problem instead of printing and exiting. A normal start is unchanged. `values` reach the worker through its environment, never its arguments. Sources come from the files Bun loads (verified with Bun 1.4.4: shell > `.env.local` > `.env.<NODE_ENV or development>` > `.env`; `.env.local` skipped under `NODE_ENV=test`), read by Bun itself (`bun --env-file`), so quoting and expansion match.
- **Not chosen:** exporting `getEnvMeta` (no type, default, owner or source, and still exits on a bad env); a static parse of `env.ts` (misses plugin env and computed schemas).

## ADR-094: Project tools in `temenos.config.ts` (2026-12-14)
- Status: accepted (same go-ahead as ADR-093). Lands before the 1.0 freeze, in `temenos` 0.2.0. Report: `design/DEVTOOLS.md` §2.2, §2.3, §3.2.
- **Problem:** a development tool needs top-level commands (`tmn env`), a hook in `tmn dev` and a way to restart the app, without being in app code. Plugin commands only exist as `tmn <plugin> <command>` for plugins in `app.use(...)`; `tmn dev` has no hook; Bun's watcher ignores `.env*` changes.
- **Decision:** `defineProjectConfig({ tools })` takes package names (`'@temenosjs/devtools'` or `['@temenosjs/devtools', options]`). A tool package's default export is `defineTool((options) => ({ name, commands?, dev? }))` from `temenos/cli`. Its commands are top-level and run in the `tmn` process. `dev(ctx)` runs inside `tmn dev` and may return a cleanup; `DevContext` has `root`, `config`, `log(text)` and `restart(reason)`, which stops the app gracefully and starts it again.
- **Lazy loading:** a tool is imported only when one of its commands or `tmn dev` runs. A production install has no dev dependencies, and `tmn db migrate` inside the generated Docker image must still work, so a missing tool is skipped (`tmn dev` notes it; its own command fails with "not installed").
- **Clashes:** a tool command named like a built-in or another tool's command is `CONFIG_INVALID`.
- **Fix that comes with it:** `tmn` is a Bun process, so it has loaded the project's dotenv files into its own environment, and every child inherited them as shell variables that beat the child's own dotenv loading. `tmn dev` and the inspect worker now drop the keys whose value came from those files before spawning.
- **Not chosen:** top-level commands from `app.use` plugins (puts a dev tool in app code and in production bundles); touching a source file to make `bun --watch` restart (edits user code).

## ADR-095: Public API reports in CI (2026-12-14)
- Status: accepted (owner's standing delegation for 1.0 work, 2026-12-14). Tooling only; no package changes.
- **Problem:** DESIGN §3 lists the public API by hand, and it had drifted (tenancy, `http`, `memoryCache`, `refine` and `transform` were missing; `testPlugin` and `StoredFile` were listed but do not exist). Nothing stopped a change to an exported type, or a new export, from reaching npm unreviewed. That is not good enough for a frozen 1.0 API.
- **Decision:** API Extractor 7.61 (`tools/api-report`, its own TypeScript 6.0, because TypeScript 7 has no JavaScript compiler API) reads the built `.d.ts` of every entry point in the `exports` of every published package. It writes `api/<package>[-<subpath>].api.md`, 41 files, which are committed. `bun run api:check` runs in CI after `build` and fails when a report differs or a report has no entry point left. `bun run api:update` rewrites them. The diff in `api/` is the acknowledgement: a reviewer sees every change to the public surface, types included.
- **Settings:** release tags (`@public` and `@beta`) are not used. A type that is reachable but not exported is listed in the report as a warning instead of failing, and API-REVIEW turns each one into an `add` or keeps it internal. Elysia's generic return types are in the reports, so an Elysia upgrade can change them; that diff needs `api:update` only, not an ADR.
- **Not chosen:** a hand-written list of names (it misses type changes); hashing the `.d.ts` files (internal refactors would fail it with nothing readable to review); `tsc --declaration` snapshots (no rollup per entry point).

## ADR-096: 1.0 API review: freeze rules and the 0.3.0 changes (2026-12-14)
- Status: accepted (owner's standing delegation, 2026-12-14). Review: `design/API-REVIEW.md`. The breaking items ship in `temenos` 0.3.0, only after 0.2.0 is on npm.
- **Decision:** keep almost all of the surface. For 0.3.0: remove 12 plugin test helpers that leaked (`sasUrl`, `sharedKey`, `encodePath`, gcs `signedUrl`, `retryDelayMs` ×2, `TIERS`, `queueName`, three `*Classifier`); rename `@temenosjs/mongodb`'s `database` to `mongoDatabase`; narrow `WebhookGuard` to `{ provider }`; add the types the API already used (`Static`, `JobRetryOptions`, `MailAddressing`, `MailMessage`, `DatabaseOptions`, `HttpClient`, `CircuitState`, `Prompter`); and let `ttl`, `expiresIn` and `heartbeat` take a `Duration`. `Flags` and `Realtime` provider contracts are experimental until a provider package ships.
- **Freeze rules from 1.0 (plugin API):** `PluginDefinition`, `PluginContext` and `*Provider` interfaces only gain optional members in a minor; a new required member needs a new `Contract.version` and a major; the shared contract suites may add tests for documented behaviour in a minor.
- **Microservices:** every §16 addition stays additive. The planned `Tracer` contract becomes optional members on `Tracing`, so the 1.x line does not ship two tracing contracts.

## ADR-097: M0 spike 1, Eden types across services; export `ErrorBody` (2026-12-14)
- Status: accepted (owner, 2026-12-15: "go with those"). Spike run early as research (owner, 2026-12-14). Report: `design/MICROSERVICES-M0.md` §1, code `spikes/ms-catalog`, `ms-members`, `ms-loans`, `ms-eden-scale`.
- **Context:** MICROSERVICES §3 relies on one service importing another's `App` type.
- **Finding:** in a Bun workspace, a service package whose `exports` point at `src/app.ts` gives exact Eden types across packages, error codes included (0.2 s for 3 services; about 3.5–4 ms of check time per route consumed). Declaration emit fails (TS2883) for any exported `routes()` using `errors`, because `ErrorBody` is reachable but not exported. A single `.use()` chain of more than about 80 modules fails with TS2589; grouping modules fixes it.
- **Options:** A) export `ErrorBody` from `temenos`; B) keep services source-only and never emit declarations; C) annotate route types by hand.
- **Decision:** A, a type-only addition (could ride with the 0.3.0 API changes, ADR-096). `tmn new system` writes source `exports` for service packages. Docs show module grouping; `tmn doctor` warns above 60 `.use()` calls on one chain.
- **Consequences:** plugin builds with `declaration: true` and routes that use `errors` work; services can publish client types outside the workspace.
- **Done (2026-12-15):** `ErrorBody` exported from `temenos` (type only), in the release after 0.3.0. The `ae-forgotten-export` warning for it is gone from `api/temenos.api.md`. `tmn new system`, the docs on grouping and the doctor warning come with M1.

## ADR-098: M0 spike 2, NATS JetStream implements `Broker` (2026-12-14)
- Status: accepted (owner, 2026-12-15: "go with those"). Report §2, code `spikes/ms-nats` (20/20 checks on NATS 2.15.3).
- **Finding:** every contract member maps (table in the report). The consumer `backoff` setting applies only to ack timeouts, not to `nak()`. Per-key order needs subject partitions. Scheduled messages give `delay`.
- **Decision:** `@temenosjs/nats` uses one durable pull consumer per service group; retries are client-side exponential delays through `nak(ms)`; after the last attempt, publish to a `DLQ` stream and `term()`, with the `MAX_DELIVERIES` advisory as a backstop; `msgID` = envelope id; ordering is opt-in per event through a partitioned stream (`{{partition(n, …)}}`) with one consumer per partition and `max_ack_pending: 1`. Minimum NATS server 2.12.
- **Consequences:** MICROSERVICES §4.1 ordering becomes opt-in (`ordered: true`) instead of on by default for every event; the default is parallel, unordered delivery.

## ADR-099: M0 spike 3, Postgres broker on its own tables, not pg-boss (2026-12-14)
- Status: accepted (owner, 2026-12-15: "go with those"). Report §3, code `spikes/ms-pgbroker/src/bench.ts`.
- **Finding:** a table broker (delivery row per group, `FOR UPDATE SKIP LOCKED`, `LISTEN/NOTIFY`) did 4,900 deliveries/s unbatched and 43,000/s with batched inserts, p99 17 ms at 1,000 events/s. pg-boss 12 publish/subscribe: 274 publishes/s, 823 deliveries/s, p50 8 ms.
- **Decision:** build `@temenosjs/broker-postgres` on its own tables; retention through a messages table partitioned by day. pg-boss stays the `Queue` provider. Position it for small systems (about 1,000 events/s); NATS above that.
- **Consequences:** MICROSERVICES §5 note changes from "pg-boss/LISTEN-NOTIFY based" to "own tables, LISTEN/NOTIFY". M2 still measures table bloat over hours, per-key ordering, and LISTEN in each supported driver.

## ADR-100: M0 spike 4, outbox relay: LISTEN/NOTIFY, one active relay (2026-12-14)
- Status: accepted (owner, 2026-12-15: "go with those"). Report §4, code `spikes/ms-pgbroker/src/outbox.ts`.
- **Finding:** commit-to-broker p50 2 ms with `pg_notify` in the transaction (polling at 100 ms: 58 ms; at 1 s: 556 ms). No loss during a broker outage; a relay crash between publish and mark-sent is absorbed by broker de-duplication. Per-key order holds only with one active relay and writers serialized per key.
- **Decision:** `emit` inside a transaction inserts the outbox row and calls `pg_notify`; the relay LISTENs on a dedicated connection, polls every 5 s as a backstop, claims 100 rows with `SKIP LOCKED`, publishes with the row's UUID as the message id, and holds a Postgres advisory lock so one instance relays at a time.
- **Consequences:** docs say per-key order is kept for writes the application serializes (same aggregate). `/ready` and `/metrics` report the backlog; shutdown flushes the relay.

## ADR-101: M0 spike 5, trace context through messages; `SpanOptions.headers` (2026-12-14)
- Status: accepted (owner, 2026-12-15: "go with those"). Report §5, code `spikes/ms-otel`.
- **Finding:** `AsyncLocalStorage` holds the OpenTelemetry context across every async boundary tested on Bun, and one trace spans HTTP → outbox → NATS → consumer → HTTP. `enterWith` (used by `Tracing.startRequest`) leaks a message's trace into the next messages when called per message in a consumer loop.
- **Options:** A) optional `headers?: Headers` on `SpanOptions`: `span()` then takes its parent from them (run-scoped, no leak); B) a new optional `startConsumer` member; C) reset the plugin's storage from core (impossible: it is private).
- **Decision:** A. Additive, one optional field, no second tracing contract (ADR-096). `emit` stores `Tracing.inject` output in the envelope headers at call time; consumers run each message in `span(name, { kind: 'consumer', headers }, fn)`.
- **Consequences:** `@temenosjs/opentelemetry` reads `headers` in `span()`. MICROSERVICES §9 names the mechanism.
- **Done (2026-12-15):** `SpanOptions.headers` in `temenos`; `@temenosjs/opentelemetry` reads it in `span()` (`plugins/opentelemetry/test/message-spans.test.ts`). Core has no caller yet: the broker consumer in M2 is the first.

## ADR-102: M0 spike 6, saga state in one table with a lease (2026-12-14)
- Status: accepted (owner, 2026-12-15: "go with those"). Report §6, code `spikes/ms-saga`.
- **Finding:** one `sagas` row per instance (status, next step, results, deadline, lease) survives SIGKILL mid-step and mid-compensation; a sweeper resumes orphaned sagas after the lease expires and compensates late ones; two sweepers never drive one saga twice. A resumed step runs again, so side effects need an idempotency key.
- **Decision:** `run(input, ctx)` and `undo(input, result, ctx)` get `ctx.key` (`sagaId:step:run|undo`); `send()` inside a step uses it as the message id. Undo is retried with backoff until it succeeds, and alerts. Lease default 10 s.
- **Consequences:** MICROSERVICES §6.3 example gains the `ctx` parameter; `tmn sagas` reads the same table.

## ADR-103: M0 spike 7, one typed client over several services (2026-12-14)
- Status: accepted (owner, 2026-12-15: "go with those"). Report §7, code `spikes/ms-gateway`.
- **Finding:** composing the services' `App` types at type level (`'~Routes'` under a prefix per service) gives an exact Eden client; it works at runtime behind a prefix-stripping proxy. The raw composition also exposes `/health` and `internal` routes, and a merged (unprefixed) shape intersects equal paths silently.
- **Decision:** a `SystemClient<{ catalog: CatalogApp, … }>` type in `temenos/services`, prefixed by service name (as in §8), dropping ops and `internal` routes. Built with the gateway (M6), after M1 settles how `internal` routes show in the type.

## ADR-104: How `tmn` looks in a terminal (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; asked for the redesign 2026-12-16). Replaces "no colour" in ADR-061 and the numbered-list prompts of ADR-062 at a terminal. No public API change: `Command`, `CommandContext` and `Prompter` are unchanged; `RunOptions.color` and `src/cli/ui.ts` are internal.
- **Decisions:**
  1. **No dependency.** `src/cli/ui.ts` writes ANSI codes itself (about 250 lines), like the runner (ADR-061) and the prompts (ADR-062).
  2. **Colour only adds.** A styled line has the same words as the plain one, plus colour and marks. Plain output keeps the lines scripts match (`error: … (CODE)`, `ok    id: …`, `created  path`, `bun install ...`); the only plain changes are those of item 6 and the `tmn new` hint on two lines. And a test checks that stripping the colour from styled help gives the plain help. Exceptions with colour only: a title line on `tmn --help`, and a count under the `doctor`/`plugin check` lines.
  3. **When colour is on.** Per stream: a terminal, `NO_COLOR` unset or empty, `TERM` not `dumb`; `FORCE_COLOR` (not `0`) forces it, `NO_COLOR` wins over it. `--json` always turns it off.
  4. **Prompts.** At a terminal with colour, `select` is picked with the arrow keys (or j/k, or the choice's number) and Enter, `confirm` with y/n/Enter, each collapsing to `✓ Question · answer`; Ctrl+C or Ctrl+D throws `CANCELLED` (exit 1). Elsewhere the line prompts of ADR-062 are unchanged.
  5. **Spinner.** `bun install` in `tmn new`, `tmn add`/`remove` and `tmn new plugin` runs behind a spinner on stderr when stderr is a terminal; Bun's own output is kept and shown only if it fails. Without a terminal it prints `bun install ...` as before.
  6. **Help (plain too).** The command list is grouped (Start, Build features, Run, Inspect, Database, Maintain, AI agents; tool and plugin commands under "From this project"), flag descriptions line up in one column, and an unknown command suggests the closest one (`Did you mean 'tmn gen'?`, one or two edits, a swap counting as one).
- **Not done:** no full-screen UI, no colour themes, no shell completion, no Windows console checks beyond ANSI (Windows Terminal reads ANSI).

## ADR-105: Microservices M1: workspace, `service()`, service tokens, `internal` routes (2026-12-16)
- Status: accepted (owner, 2026-12-16: "start microservices", under the standing "do what is best for temenos", 2026-12-14). Implements MICROSERVICES §2, §3, §7 (service identity part) and the runtime half of §18 M1. All additive (ADR-096): new entry points `temenos/services` and `temenos/workspace`, optional `createApp({ service })`, optional `RoutesOptions.internal`; no 1.0 signature changes.
- **Decisions:**
  1. **`defineWorkspace` (`temenos/workspace`)** validates names (lowercase words joined by `-`), folders (inside the workspace, unique), ports (unique) and `broker` (`'postgres'` default, `'nats'`). It returns the frozen workspace typed by its service names. `temenos.workspace.ts` is read synchronously with Bun's `require`.
  2. **`service<App>(name, options?)` (`temenos/services`)** is Eden's `treaty` with a fetcher built on the existing `http` internals: timeout 3 s (§19), the `http` retry rules (safe methods, or an `Idempotency-Key`), a circuit breaker (5 failures in 30 s, open 15 s) and a bulkhead of 100 calls in flight, **per client** (make one client per service and share it; per-name sharing would silently ignore a second client's options). Propagates `x-request-id`, `traceparent` and a service token.
  3. **No answer is still an answer.** A timeout, an unreachable service, an open circuit or a full bulkhead give the caller the standard error body as a typed Eden error: `504 SERVICE_TIMEOUT`, `503 SERVICE_UNAVAILABLE`, `503 CIRCUIT_OPEN`, `503 SERVICE_BUSY`. Error bodies of the callee are passed on whole (no 4 KB cut).
  4. **`if (error) throw error`.** The client marks each answer's `error`; thrown from a handler, the error handler answers `503 SERVICE_UNAVAILABLE` (callee `5xx` or no answer) or `502 BAD_GATEWAY` (callee `4xx`) and logs the service and code, instead of a `500`.
  5. **Error narrowing by status.** Elysia types a route's `422` as its own validation shape, so `error?.value.code` does not type-check across the union; examples narrow with `error.status === 404` first, which gives the exact codes (MICROSERVICES §3 example updated).
  6. **Service tokens: HS256 JWTs with one shared system secret** (`SERVICE_SECRET`, at least 32 characters; `SERVICE_SECRET_PREVIOUS`, comma-separated, still accepted during rotation). Claims `iss` (caller), `aud` (callee), `iat`, `exp` (60 s; at most 300 s accepted; 30 s clock skew) and `usr` (the acting user, or `null`). Sent as `x-service-token`. A shared secret means a compromised service could sign as another; per-service asymmetric keys are an additive option for M5. A request with a token that fails any check is refused `401 INVALID_SERVICE_TOKEN`, never treated as anonymous.
  7. **Identity:** `createApp({ service: { name } })`, default `SERVICE_NAME`. The callee checks `aud` against it.
  8. **Acting user:** a valid token's `usr` becomes the request's `user` on every route, as a login would; `callerService()` names the calling service.
  9. **`routes(prefix, { internal: true })`:** only calls with a valid token (`401 SERVICE_TOKEN_REQUIRED` otherwise); no login needed; hidden from the API reference (`detail.hide`) and marked `x-internal`, so `tmn routes` shows access `internal` and the gateway (ADR-103) can drop them. `user` is typed `AuthUser | null`. Not combinable with `public`.
  10. **Addresses:** `options.url`, else `<NAME>_URL` (read on every call, parsed once per value), else outside production the service's port in `temenos.workspace.ts` (`http://localhost:<port>`). With `NODE_ENV=production` every app checks at `listen()` that each `service()` client of the process has an address and refuses to start otherwise. Only in production: the clients are known per process, not per app, and a test process holds many apps (CI showed a fixture's client failing other suites' `listen()`); elsewhere the first call fails with the same message.
- **Consequences:** `@elysiajs/eden` (an optional peer) is needed by apps that import `temenos/services`. The CLI half of M1 (`tmn new system`, `tmn gen service`, `tmn dev --all`, `tmn doctor --system`) follows in its own change.

## ADR-106: Microservices M1 CLI: `tmn new system`, `tmn gen service`, `tmn dev --all`, `tmn doctor --system` (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "start microservices", 2026-12-16). The CLI half of MICROSERVICES §18 M1 (§2, §10, §15). No public API change: the commands are built-in, `src/cli/workspace.ts` and `commands/system.ts` are internal. `defineWorkspace` now accepts an empty `services` (a new system has none).
- **Decisions:**
  1. **`tmn new system <folder>`** writes the root only: `package.json` (`workspaces: ['services/*', 'packages/*']`, `dev: tmn dev --all`, `doctor: tmn doctor --system`), `temenos.workspace.ts` with no service, `packages/contracts`, `.env.example` (`SERVICE_SECRET`), `.gitignore`, a system `AGENTS.md` and a README. Services come from `tmn gen service`, so a system never starts with example services.
  2. **`tmn gen service <name>`** is `tmn new` (same questions and flags) into `services/<name>`, without the AI kit (the system's `AGENTS.md` covers it; `tmn ai install` adds it) or git. The template gains `service=yes` (writes `createApp({ service: { name } })` and `SERVICE_SECRET` in `.env.example`) and `{{port}}` (the `PORT` default and `.env.example`; 3000 for a plain app, unchanged). The package is `@<system>/<name>` with `exports: { '.': './src/app.ts' }` (ADR-097) and `@elysiajs/eden` as a dependency. The port is `--port` or one above the highest (3001 first). The entry is added to the workspace file by an AST edit.
  3. **The CLI reads `temenos.workspace.ts` without running it** (oxc), so `tmn gen service` works before `bun install`; a file whose values are not literals is run instead.
  4. **`tmn dev --all | <service...>`** spawns `bun --watch` per service with `PORT`, `SERVICE_NAME`, every `<NAME>_URL` and the system's dotenv values (`SERVICE_SECRET`; a random one for the run when missing, with a warning). The shell wins over all of it. Output is line-prefixed with the service name in a colour per service; `--grep` keeps matching lines (a request id is the same on both sides of a call). Ctrl+C stops every service.
  5. **`tmn doctor --system`** is static (no service is booted): errors for an import of another service's `*.schema.*`, `database/` or `migrations/` (relative or `@<system>/<other>/...`) and for `service('<name>')` naming no service of the workspace (or itself); warnings for a non-type import of another service's code, a service package not exporting its source, an app not naming its service, more than 60 `.use()` calls (ADR-097), no `SERVICE_SECRET` for development; and the inventory of `internal` route modules.
- **Not done:** `tmn dev` does not proxy or stub services that are not started (MICROSERVICES §10); their `<NAME>_URL` still points at their workspace port.

## ADR-107: Plugins add to the API reference: `definePlugin({ openapi })` (2026-12-16)
- Status: accepted (owner asked for Better Auth's routes in `/docs`, 2026-12-16; standing "do what is best for temenos", 2026-12-14). Additive public API change in 1.x (ADR-096): a new optional `PluginDefinition.openapi` field and the `OpenAPIAdditions` type.
- **Context:** `@temenosjs/better-auth` serves Better Auth behind one catch-all route, so `/docs` showed a single meaningless `GET /api/auth/*`. Better Auth can describe its own routes (its `openAPI()` plugin, `auth.api.generateOpenAPISchema()`), but a plugin had no way to hand that to the app's document, which `createApp()` builds before plugins are used.
- **Decisions:**
  1. `definePlugin({ openapi: (options) => OpenAPIAdditions | Promise<OpenAPIAdditions> })`, where `OpenAPIAdditions` is `{ paths?, components?, tags? }` in plain OpenAPI. The hook gets the resolved options, so paths follow the plugin's `prefix`.
  2. Stored in the app's store under `temenos:openapi:<plugin name>` (like `commands`); `src/elysia/openapi.ts` reads it when `/docs/json` is first built, so it costs nothing when the docs are off and runs once per document.
  3. Merge rule: what the app documents wins (paths per method, components per section and name, tags by name). A hook that throws is logged at `warn` and left out; the rest of the reference still loads.
  4. `@temenosjs/better-auth` hides its catch-all route (`detail: { hide: true }`) and, when `auth.api.generateOpenAPISchema` exists, adds Better Auth's paths under the prefix, its components (`User`, `Session`, ..., `apiKeyCookie`) and its tags, renamed `Default` -> `Auth` and `<Plugin>` -> `Auth: <Plugin>`. `BetterAuthInstance.api.generateOpenAPISchema` is optional, so instances without `openAPI()` still fit.
  5. `tmn new --auth better-auth` turns on `openAPI({ disableDefaultReference: true })`: one reference, at `/docs`.
- **Not done:** Better Auth's `GET <prefix>/open-api/generate-schema` stays served (it is Better Auth's own endpoint, documented there); Temenos does not rename component schemas that clash with the app's (the app's win, as with paths).

## ADR-108: Microservices M2 core: `Broker` contract, versioned events, outbox to broker, inbox, DLQ (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "start microservices", 2026-12-16). Implements the core half of MICROSERVICES §4.1, §5 and §18 M2. All additive (ADR-096): `event(name, schema, { version })`, the `Broker` contract (marked `@experimental` until the first microservices release), optional `DatabaseProvider.inbox`, `memoryBroker()` and `brokerContract` in `temenos/testing`; `emit` and `on` keep their 1.0 signatures.
- **Decisions:**
  1. **What crosses services: an event with a `version`.** The runtime cannot see which events a contracts package exports, so `event(…, { version: 1 })` marks them (the §4.1 example already declares them so). In an app with a `Broker` provider, `emit` publishes such an event to the topic `<name>.v<version>` and `on` subscribes the service to it, with the service name as the consumer group (`createApp({ service: { name } })` or `SERVICE_NAME`; a missing name is a `TemenosConfigError`). Without a broker it is an ordinary in-process event, so a monolith and a system run the same code. Events without a version never leave the process.
  2. **The outbox is the existing one (ADR-046), not a second table.** A versioned `emit` writes one outbox row named `temenos.publish` whose payload is the whole envelope and whose id is the message id, in the business transaction. Handing it to the broker is a listener of that row, so the existing delivery runs it: right after commit on the emitting instance (the M0 spike's p50 of 2 ms without a dedicated LISTEN connection), and on any instance's 5 s relay after a crash. Unlike other listeners it never becomes a dead letter: it is retried with backoff capped at 30 s until the broker has it, so a broker outage loses nothing. A relay crash between publish and complete re-publishes the same id, which the broker drops (and the inbox catches outside its window). This replaces ADR-100's LISTEN/NOTIFY relay: the emitting instance needs no wake-up, and the advisory-lock single relay only matters for per-key order, which stays opt-in and later (item 7).
  3. **Envelope** (`BrokerMessage`): id, topic, type, version, occurredAt, source, requestId, actor (user id), headers (`traceparent` from `Tracing.inject` at `emit` time, ADR-101), payload.
  4. **Inbox per listener, in the listener's transaction.** Each listener of a delivered message runs in its own `transaction()` that first records `(<event>:<listener>, message id)` through `DatabaseProvider.inbox.record`; a record that exists means "already handled", and a listener that throws rolls its record back with its writes. A message is acked when every listener has handled it, so on a redelivery the listeners that finished skip and only the failed ones run again. `@temenosjs/drizzle` gains `inboxTable()` (Postgres, MySQL, SQLite); records older than 7 days are pruned hourly behind the database lock. Without an inbox table, a bounded in-memory set de-duplicates (warning in production).
  5. **Retries and DLQ are decided by core, applied by the broker.** The handler returns `ack`, `retry` after `1 s · 2^(n-1)` (capped at 60 s), or `dead` after 5 deliveries (§19); a payload that does not match the event's schema goes to the dead-letter queue at once. The broker keeps dead letters per group, and `deadLetters.retry` re-delivers to that group only (ADR-098: NATS `nak(delay)` and a DLQ stream). Each delivery runs as the message's actor and request id, in a `consumer` span continuing the sender's trace through `SpanOptions.headers`.
  6. **`memoryBroker()`** (`temenos/testing`) implements the whole contract in memory (groups shared by instances, de-duplication, delayed redelivery, dead letters, `down()`/`up()`, `published()`, `settle()`), so several services' apps can be tested in one process. Every provider passes `brokerContract` (11 checks).
  7. **Not in this change:** ordering keys (`ordered: true`, ADR-098/100) and broker metrics on `/metrics` come with the broker plugins; `@temenosjs/broker-postgres` and `@temenosjs/nats` follow in their own changes, then `tmn dlq`.

## ADR-109: `@temenosjs/broker-postgres` (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "start microservices", 2026-12-16). The Postgres provider of the `Broker` contract (ADR-108), on its own tables as ADR-099 decided. New package, no core API change (the CLI's plugin list gains it and a `Broker` kind).
- **Decisions:**
  1. **No dependency.** Bun's `SQL` (Bun 1.4+) does queries and `LISTEN` (`sql.listen`, reconnecting by itself), so the plugin adds no driver. `engines.bun` is `>=1.4`.
  2. **One shared broker database** (`url`), not each service's own: services must reach the same tables. Tables live in a schema of their own (`temenos_broker`), created on start behind an advisory lock: `messages` (id primary key, so a second publish of an id is dropped for the retention), `subscriptions` (topic, group: a group that subscribed once keeps receiving while none of its instances runs) and `deliveries` (one row per message and group).
  3. **Publish** inserts the message and one delivery per subscribed group in one statement, then `pg_notify(<schema>_wake, topic)` in the same transaction. **Subscribe** runs a loop per subscription: claim up to `prefetch` due deliveries with `FOR UPDATE SKIP LOCKED` and a lease (60 s), woken by the notification or a 1 s poll (delayed redeliveries). `ack` deletes the delivery, `retry` moves `available_at`, `dead` sets `dead_at` and the reason. A lease that runs out (a crashed instance) makes the delivery claimable again and counts as an attempt.
  4. **Retention by delete, not daily partitions.** ADR-099 proposed partitioning `messages` by day. A prune every 10 minutes deletes messages older than `retentionDays` (7) that no delivery still references (dead letters keep their message), with an index on `published_at`. Partitions can come later if bloat shows up in a long run; they change no API.
  5. **Dead letters** are `deliveries` rows with `dead_at`; their id is the delivery id, `retry` resets the row (attempt 1, due now) for that group only, `discard` deletes it.
- **Consequences:** passes `brokerContract`; positioned for about 1,000 events/s (ADR-099), NATS above that. Not done here: per-key ordering, broker metrics (`/metrics`), `tmn dlq`.

## ADR-110: `@temenosjs/nats` (2026-12-16)
- Status: accepted (owner, 2026-12-15: "NATS JetStream first", §19; standing "do what is best for temenos"). The production provider of the `Broker` contract (ADR-108), as ADR-098 mapped it. New package; deps `@nats-io/jetstream` and `@nats-io/transport-node` 3.x.
- **Decisions:**
  1. **Two streams**, created or updated on start: `TEMENOS` (subjects `events.>` and `retry.>`, limits retention with `max_age` 7 days, `duplicate_window` 120 s) and `TEMENOS_DLQ` (`dlq.>`, `allow_direct` so dead letters are read without a consumer). Names are options, so several systems can share a server.
  2. **Publish** to `events.<topic>` with `msgID` = the message id (the outbox's row id), so a relay that publishes twice stores one message.
  3. **One durable pull consumer per service and event** (`<group>__<topic>`), `filter_subjects` = `events.<topic>` and `retry.<group>.<topic>`, `deliver_policy: new`, explicit acks, `ack_wait` 60 s (a crashed instance's delivery comes back), `max_deliver` 50 only as a backstop (core decides dead letters after 5). The service's instances share it. At most `prefetch` handlers run at once per subscription.
  4. **Outcomes:** `ack` is `ackAck`; `retry` is `nak(delayMs)` (ADR-098: the consumer `backoff` does not apply to `nak`); `dead` publishes the message to `dlq.<group>.<topic>` with the group, reason and attempts in headers, then `term()`.
  5. **Dead letters** are named by their sequence in the DLQ stream. `retry` publishes the message to `retry.<group>.<topic>` (only that group's consumer reads it, as a first delivery) and deletes it from the DLQ; `discard` deletes it.
  6. **Connection:** `NATS_URL` or `servers` (credentials in the URL). The connection opens on start; every call waits for it. `/ready` pings with `rtt()`. Shutdown closes the subscriptions (in-flight handlers finish) and drains the connection.
- **Not done:** per-key ordering (partitioned subjects, ADR-098), account/permission generation (M5), broker metrics and `tmn dlq` (next change). CI and `docker-compose.yml` gain a `nats` service (port 14222).

## ADR-111: `tmn dlq` and broker metrics (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14). Completes the operations half of MICROSERVICES §18 M2 (§9). No public API change: a built-in command and three lines on `/metrics`.
- **Decisions:**
  1. **`tmn dlq list [--group] [--limit] | show <id> | retry <id> | discard <id> --yes`** loads the app in the CLI worker, starts its plugins and calls the `Broker` provider's `deadLetters`. Run it in any service of the system: the dead-letter queue is the broker's, so every service sees every group (`--group` narrows). `discard` deletes for good, so it refuses without `--yes`. `--json` gives the letters as the contract returns them.
  2. **The CLI worker never consumes.** It sets a global flag before loading the app, and `on()` does not subscribe when it is set: `tmn dlq`, `tmn doctor` and plugin commands start the app's plugins, and a listener running inside the CLI would take messages from the service.
  3. **`/metrics`** (when on) adds `temenos_messages_published_total{topic}` and `temenos_messages_handled_total{topic,outcome}` (counters of this instance; outcome `ack`, `retry`, `dead`) and `temenos_dead_letters{service}` (a gauge read from the broker at scrape time). Alert on the gauge.
- **Not done:** outbox lag and consumer lag need a backlog count from the outbox store and the broker (contract additions), left for when a dashboard needs them; `tmn replay` is M4.

## ADR-112: Ordering keys and messaging lag metrics (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "go ahead" with M3 and M2's open items, 2026-12-16). Closes the two items ADR-108 item 7 and ADR-111 left open (MICROSERVICES §4.1, §9). All additive: `event(…, { ordered })` and `EventDefinition.orderKey`; on the experimental `Broker` contract `BrokerMessage.key`, `subscribe({ ordered })` and an optional `backlog()`; an optional `OutboxStore.backlog()` and the `Backlog` type.
- **Decisions:**
  1. **Opt-in per event, keyed by a payload field.** `ordered: true` orders by the first field named `id` or ending in `Id` (MICROSERVICES §4.1's "first id field"); a string names the field. It needs a `version` (order is kept over the broker) and a string or number field; anything else is a `TemenosConfigError` at `event()`. The envelope carries the value as `key`.
  2. **Consumer side: one message per key at a time, a retry holding its key.** An ordered subscription gets the messages of one key in publish order; the next waits until the one before is acked or dead (a dead one releases the key: the rest of the key keeps flowing, and the dead letter is retried later out of order, which `tmn dlq` users choose). Messages of other keys are not held. Memory broker: held keys per group, a retried message goes back to the front. Postgres: a `key` column (added with `alter table … if not exists`), and an ordered claim takes only the oldest live delivery of each key (`not exists` an older undead one), so two instances never run one key at once. NATS (ADR-098's partitioned subjects): a keyed message is published to `events.<topic>.k<nn>`, one of 64 fixed buckets by FNV-1a of the key (the same in every service, whatever its settings); an ordered subscription opens `orderedPartitions` (default 8) durable consumers, each filtering its share of the buckets with `max_ack_pending: 1`. A `nak(delay)` keeps its slot (checked against a 2.12 server), so the partition waits for the retry: a retry also holds the keys that share its partition. Unordered consumers also filter `events.<topic>.*`, so they get keyed messages too.
  3. **Publishing side: commit order per key, a failed publish holding its key.** The outbox listener that hands a keyed message to the broker takes a place in a per-key chain when the emitting transaction commits (commit order, before the fast path's claim can reorder them) and waits for the place before it, at most 10 s. A keyed message whose publish failed (broker down) is remembered for 2 minutes (renewed at each failure), and a later message of the key throws instead of overtaking it, so it goes back to the outbox behind it; the relay hands claimed messages over oldest first (`occurredAt`). The 2-minute hold ends a wait for a message another instance's relay published after this one gave up on it. Holds between instances are not coordinated: order holds for writes the application serializes per key (ADR-098/100), which is what the guide says.
  4. **Lag on `/metrics`.** `temenos_outbox_pending` and `temenos_outbox_lag_seconds` (age of the oldest undelivered row) from `OutboxStore.backlog()` (drizzle Postgres, MySQL and SQLite), shown whenever the store offers it, broker or not; `temenos_consumer_pending{topic}` and `temenos_consumer_lag_seconds{topic}` per versioned event the service listens to, from `Broker.backlog({ topic, group })` (memory and Postgres know the age; NATS sums `num_pending + num_ack_pending` over the service's consumers and reports age 0). Both are read at scrape time; a failing read logs a warning and leaves its lines out. `brokerContract` gains an ordering check (always) and a backlog check (when offered).
- **Consequences:** ordered events cost throughput (one message in flight per key, per partition on NATS). Rejected: a per-key sequence number in the database (a table and a write per emit for every ordered event) and a single advisory-lock relay (ADR-100: it serializes every message of the service, not one key, and adds the relay latency to every publish).

## ADR-113: Microservices M3: commands, dual-version publishing, `tmn contracts` (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "go ahead" with M3, 2026-12-16). Implements MICROSERVICES §4.2, §12 and §18 M3. All additive (ADR-096): `command`, `send`, `handle`, `CommandDefinition`, `CommandOptions`, `AlsoAs` and `EventOptions.alsoAs` in `temenos`; the built-in `tmn contracts`; two checks in `tmn doctor --system`. `emit` and `on` keep their signatures.
- **Decisions:**
  1. **A command is a versioned event with one consumer.** `command(name, schema, { owner, version })` returns an `EventDefinition` with `kind: 'command'` and `owner`, so `send` and `handle` reuse the whole event path: outbox after commit, broker topic `<name>.v<version>`, inbox, retries and dead letters (ADR-108). Only the owner subscribes, so a command reaches one service. Without a broker, `send` runs the app's own `handle` in-process (a monolith), and warns when there is none. `send(event)` and `handle(event)` are refused, so the two kinds stay apart.
  2. **One handler, in the owner, checked twice.** At start: a second `handle` of a command in one app, or a `handle` in an app whose service name (`createApp({ service })`, `SERVICE_NAME`) is not the owner, is a `TemenosConfigError` (the app does not start). A monolith has no service name, so it is not checked there. Across the system: `tmn doctor --system` reads every service's source for `handle(X)` of a contract imported from `@<system>/contracts` and fails on two handlers, a handler outside the owner, a command sent that nobody handles, or an owner that is not a service of the workspace.
  3. **Listeners are kept per version.** A versioned event's listeners are keyed by its topic (`loans.loan-opened.v1`), not its name, so `on(V1)` and `on(V2)` in one app each get their own version, in-process as over the broker. Outbox rows of in-process versioned events are named by topic too. Only rows written by 1.1.0 for a versioned event without a broker, and not yet delivered at the upgrade, are affected (they are not claimed); that window is minutes and the release is hours old.
  4. **Dual versions on the definition, not on each `emit`.** MICROSERVICES §12 sketched `emit(…, { alsoAs: 1 })`. `event(name, schemaV2, { version: 2, alsoAs: { event: V1, map } })` instead lives in the contracts package, where the migration is planned, so every publisher of v2 also publishes v1 without changing a call, and `map` is typed from v2's data to v1's. It must name the same event at a lower version. `emit` checks both payloads before queueing either, so a bad `map` fails the request instead of publishing half. `command` takes `alsoAs` the same way.
  5. **`tmn contracts check | update | graph` against a recorded snapshot.** `packages/contracts/contracts.json` (written by `tmn new system`, `tmn contracts update`) records each versioned contract's kind, owner, order key and JSON Schema. `check` loads the package in the CLI worker and fails (`CONTRACTS_BREAKING`, exit 1) on a removed contract, a field removed or renamed, a type changed, a field that became required or is no longer required, a required field added, or a changed owner; a new contract or optional field is compatible and only noted. `update` records, refusing a break without `--accept-breaking`, so a break is an explicit, reviewable diff of `contracts.json`. Comparing with "the last released version" (§11) would need the package as published; a committed snapshot works the same in CI without a registry. `graph` lists publishers (`emit`/`send`, `alsoAs` counted) and consumers (`on`/`handle`) per contract from the services' source, following `import { X as Y }`.
- **Consequences:** the system template gains `contracts.json`, a `contracts` script and AGENTS.md rules. Not done: `t.commands.sent()` and the other test fakes of §11 (M6), `tmn gen event --contract`.

## ADR-114: Microservices M4: sagas (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "start M4 and keep going, developer experience first", 2026-12-16). Implements MICROSERVICES §6.3 and the saga half of §18 M4. All additive (ADR-096): `defineSaga` and its types in `temenos`; `SagaStore`, `SagaRecord`, `SagaStatus`, `SagaLogEntry` and `DatabaseProvider.sagas` in the plugin contracts; `memorySagaStore` in `temenos/testing`; `sagaStoreContract` in `temenos/testing/contracts`; `sagaTable` in `@temenosjs/drizzle` (Postgres, MySQL, SQLite); the built-in `tmn sagas`.
- **Decisions:**
  1. **A builder, so results are typed.** §6.3 sketched `steps: [{ name, run, undo }]`. TypeScript cannot infer each element's result from an array of object literals whose `run` takes a contextually typed input (tried: results came out `unknown`). `defineSaga(name, { input, timeout }).step(name, { run, undo })` infers each step's result, so `undo` gets it typed and later steps read `ctx.results['reserve-copy'].copyId` typed. A step with `waitFor: Event` has the event's data as its result (`undo` gets it or `undefined` after a timeout). The saga is an Elysia plugin (`.use(BorrowSaga)`) with `step`, `start`, `status` and `sagaName`; none clashes with an Elysia method.
  2. **Each step runs in a transaction with its progress.** With a database plugin, `run` (or `undo`) and the write of the saga's next state commit together, so a step's own writes happen exactly once even across crashes: a crash before the commit rolls both back and the step runs again. Work outside the service is at least once; `ctx.key` (`<sagaId>:<step>`, `…:undo`) is its idempotency key, and commands are de-duplicated by the receiver's inbox anyway. A step that calls another service holds a connection while it waits; long work belongs in a command plus `waitFor`.
  3. **State is one row per run, versioned, with a lease.** `SagaStore` keeps the whole `SagaRecord` (JSON) plus a few columns to find rows (`status`, `version`, `wake_at`, `name`, `created_at`). Every write is compare-and-set on `version`. An instance takes a run by writing itself as `leaseOwner` with `wakeAt` = now + 30 s, renews every 10 s while a step runs, and clears it when the run waits or backs off. `wakeAt` is the one "look again" time: a lease end, a retry time or the deadline. Every instance asks `due(now)` every 5 s and right after start, so a run whose instance crashed is taken over once its lease ends, and retries and timeouts fire on any instance. No new contract for locks: the version check is the lock.
  4. **Replies find their saga through the request id.** A step runs as request `saga:<id>:<index>`; `send`/`emit` carry the request id in the envelope (ADR-108), a handler runs with it, and the events it emits carry it on. So `waitFor: CopyReserved` matches the reply to this run with no correlation field in the contract, in-process and over a broker. When the event comes from unrelated work, `waitFor: { event, match: (data, input) => boolean }` scans the runs waiting at that step (fine to thousands; a correlation index can come later). An event that arrives while the step's `run` has not finished is kept in `received` and taken when it does.
  5. **Failure policy.** A step is retried (`retries`, default 3, 1 s doubling to 60 s), then the saga undoes the finished steps in reverse order. `ctx.fail(reason)` and an event in `failOn` fail at once; `failOn` skips the step's own undo (the work was refused). A `timeout` undoes too, including the step being waited on. An undo is retried 10 times, then the run stops as `failed`: a person looks (`tmn sagas show`) and resumes it (`tmn sagas retry`). Undo forever was rejected: it hides a broken undo behind an endless loop.
  6. **Memory without a table.** Like events and the inbox, an app without `sagaTable()` keeps runs in memory and warns once in production. Tests use it, or share one `memorySagaStore()` between two apps to act out a crash.
- **Consequences:** `testApp`'s `events.flush()` also waits for saga work in flight. Not done in this PR: `readModel` and `tmn replay` (the other half of M4); a saga's own `onDone`/`onUndone` hooks (add a last step, or read `status`); `t.sagas` test helpers (M6).

## ADR-115: Microservices M4: read models and `tmn replay` (2026-12-16)
- Status: accepted (same approvals as ADR-114). Implements MICROSERVICES §6.2 and §9 replay, finishing §18 M4. Additive: `readModel`, `ReadModel`, `ReadModelApi`, `ReadModelOptions` in `temenos`; optional `BrokerProvider.replay` (memory broker, `@temenosjs/broker-postgres`, `@temenosjs/nats`); the built-in `tmn replay`.
- **Decisions:**
  1. **`readModel(name, { reset }).from(Event, handler)`.** A read model is listeners plus a name and a way to empty it. `.from`, not `.on`: the object is an Elysia plugin and Elysia has its own `on`. Only versioned events (another service's) are accepted: an in-process event has no retained history to replay. Its handlers are ordinary listeners (`read-model:<name>`), so inbox, retries and dead letters apply.
  2. **Replay reads the broker, not the outbox.** `BrokerProvider.replay({ topic, since }, handler)` hands over the messages the broker still keeps, oldest first, without touching any consumer group: memory keeps its log; Postgres pages `messages` by `(published_at, id)`; NATS opens an ordered consumer filtered to `events.<topic>` and `events.<topic>.*` (keyed subjects, ADR-112) and deletes it after. Retention bounds what can be rebuilt (7 days by default, §19); a longer history is the owner service's job (a bulk export), not the broker's.
  3. **One order across events.** `tmn replay` collects the messages of all the read model's topics, sorts them by `occurredAt` and applies them one at a time, so "updated then removed" stays in that order across two topics. It holds them in memory: fine for days of a service's events; a streaming merge can come when someone needs it.
  4. **Reset needs `--yes`.** Without `--keep`, replay runs `reset` first (it deletes the copy), so the CLI asks for `--yes`. With `--keep` (and usually `--since`) messages are applied over the copy, which is why handlers must be upserts. A message that no longer matches the event's schema is skipped and counted, not fatal.
  5. **Runs in the CLI worker.** The worker loads the app with `temenos.inspecting` set, so no subscription consumes while replay runs, and runs handlers with the original request id and actor.
- **Consequences:** M4 is done. Not done: replay into a shadow table and swap (zero-downtime rebuild); `tmn replay` across every read model at once.

## ADR-116: Microservices M5: security and observability across services (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "complete all", 2026-12-16). Implements MICROSERVICES §7 and §9 tracing, §18 M5. Additive: `jwt({ privateKey, previousKeys, jwksPath })` and `sign({ privateKey })` in `@temenosjs/jwt`; `tmn contracts permissions`; schema flags `encrypt: true` and `pii: true` honoured on event and command fields; `MESSAGE_ENCRYPTION_KEY`.
- **Decisions:**
  1. **Users: one signer, a key pair, JWKS for the rest.** The service that signs in users holds the private key (Ed25519, EC P-256 or RSA, algorithm taken from the key), serves its public keys at `/.well-known/jwks.json` (kid = JWK thumbprint, `previousKeys` for rotation), and every other service uses the existing `jwt({ jwks })`. No service but the signer can forge a token, which a shared HS256 secret could not give. Per-service asymmetric *service tokens* stay HS256 (ADR-105): the shared `SERVICE_SECRET` is already per-system and rotatable, and a key per service adds a key-distribution problem without changing who can call whom.
  2. **The acting user rides in the message, signed.** `emit`/`send` inside a request add the header `temenos-user`: the whole user, base64url, with an HMAC over `<message id>.<user>` by `SERVICE_SECRET`. Bound to the message id and not expiring (messages wait for days). The consumer runs its listener as that user when the signature checks and the id equals `actor`; otherwise as `{ id: actor }`, as before. No secret, no header.
  3. **Publish permissions come from the code.** `tmn contracts permissions` reads the contract usage graph (ADR-113, now also counting a read model's `.from` and a saga's `waitFor`/`failOn` as consumers) and writes a nats-server `authorization` block: one user per service that may publish `events.<topic>` and `events.<topic>.*` only for the contracts its code emits or sends, plus its `retry.<service>.>` and `dlq.<service>.>`, JetStream's `$JS.API.>`/`$JS.ACK.>` and `_INBOX.>`. Verified against a real nats-server: a service's own keyed and unkeyed publishes, subscriptions and replay work; a publish to another service's topic is a permissions violation. The NATS client ignores `user:pass@` in an address, so `@temenosjs/nats` now takes them out and passes them as `user`/`pass`. The Postgres broker has no per-topic rights (one shared schema); its isolation is the database role.
  4. **Field encryption is opt-in per field, with a system key.** `t.String({ encrypt: true })` in a contract is AES-256-GCM-encrypted (the `temenos/crypto` format) with `MESSAGE_ENCRYPTION_KEY` when the envelope is made, so the outbox, the broker and the DLQ hold only ciphertext; the consumer decrypts before validating. A message it cannot decrypt is a dead letter. Only string fields (an encrypted number would no longer match its schema). Header `temenos-encrypted: 1` marks such messages, so old messages and other events pass untouched.
  5. **Redaction uses the same flags.** Field names flagged `pii`, `secret` or `encrypt` in any event or command are added to the keys every log line redacts (next to the route-schema flags), and `tmn dlq list|show` replace them per the event's schema.
  6. **Tracing needed no change.** M0/M2 already put the trace in the envelope at emit time and continue it in the consumer (`SpanOptions.headers`); a new test with two apps and the OpenTelemetry plugin proves the M5 exit criterion: the consumer span is a child of the emitting request's span, in the caller's trace.
- **Consequences:** M5 is done. Not done: broker credential generation for the Postgres broker; message signing of the whole envelope (the transport and broker permissions cover integrity between services).

## ADR-117: Microservices M6: system tests and the gateway (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "complete all", 2026-12-16). Implements MICROSERVICES §8, §11 and §18 M6; ADR-103's `SystemClient`. §19 answer 2 said the gateway follows the first microservices release: that was 1.1.0, so it ships now as its own package. Additive: `testSystem`, `fakeService`, `runSaga` and `memoryBroker().redeliver/hold/release` in `temenos/testing`; `forwarder`, `SystemApp`, `SystemClient` in `temenos/services`; new `@temenosjs/gateway`.
- **Decisions:**
  1. **Services in one process are reached by name, not by port.** A process-wide map of in-process services (`testSystem` and `fakeService` fill it) is consulted by every `service()` client before it looks up an address; the call still goes through the client's timeout, retries, circuit breaker and bulkhead, and through a real signed service token. So a system test checks the same failure handling production has, with no ports and no env juggling. `testSystem({ catalog: catalogApp, loans: loansApp })` takes the apps by name (typed; names alone could not type the clients), checks each app's own service name matches, shares one `memoryBroker()`, sets a random `SERVICE_SECRET` when none is set, and shortens retry and relay waits to milliseconds (restored by `stop()`).
  2. **Faults are named after what goes wrong.** `faults.down/slow/failing(service)` act on the in-process call; `faults.brokerDown()`, `faults.duplicate()` (redelivers published messages past the broker's de-duplication; the inbox must drop them) and `faults.outOfOrder(work)` (holds deliveries, then releases them in reverse) act on the memory broker. `heal()` ends them.
  3. **Fakes are typed by the real app.** `fakeService<CatalogApp>('catalog')` mirrors the Eden client's paths; each method is a `FakeRoute` with `returns(data)` checked against the route's response type, `fails(status, body)` and `calls`. A path parameter given a value matches it, given nothing matches any. An unset route answers `501 FAKE_NOT_SET`, so a missing stub is loud.
  4. **`runSaga(t, Saga, input, { faults })`** starts a saga in a test app and waits for it to finish; step faults (`error`, `error-once`, `fail`, `undo-error`) are injected in the runner before the step's own code, so the retry and undo paths are tested without changing the saga.
  5. **The gateway is a Temenos app with one plugin.** `gateway({ routes: { '/catalog': 'catalog' } })` forwards each prefix to its service with the prefix taken off, through `forwarder(name)` (the `service()` machinery for raw requests). With `auth: 'verify'` (default) the gateway's own auth plugin checks the user once; `authorization`/`cookie` stay at the edge and the user goes on in the service token, marked `edg`: the callee takes the user but records no calling service, so its `internal` routes refuse the call. That closes internal routes at the service, not by a path list at the edge (which also closes `/internal`, `/health`, `/ready`, `/metrics`, `/docs` with `404`). Rate limits are the app's existing ones, as a route option on the proxy routes. `/docs` merges each service's OpenAPI under its prefix, component names prefixed with the service; a service that cannot be read is named on the page instead of failing it.
  6. **`SystemApp<{ catalog: CatalogApp, … }>`** composes the services' `~Routes` under their names and drops `health`, `ready`, `metrics`, `docs` and `internal`, so `treaty<SystemApp<…>>(gatewayUrl)` is a typed client over the whole system. `internal` routes are dropped by their path (`/internal/...`, which the generators write): a module's type does not carry its `internal` flag.
  7. **A fix found on the way:** route lookups by method (login, CSRF, rate limits, body limits, idempotency, validation) missed `.all()` routes; they now match `ALL` too.
- **Consequences:** M6 is done. `tmn add gateway` installs it (catalogue entry `provides: 'Gateway'`). Not done: WebSocket/SSE pass-through, response streaming (bodies are buffered).

## ADR-118: Microservices M7: `tmn build --all`, `tmn gen infra`, `tmn extract` (2026-12-16)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "complete all", 2026-12-16). Implements MICROSERVICES §13, §14 and §18 M7; §19 answer 3 (Compose only). CLI only: no change to the runtime API.
- **Decisions:**
  1. **`tmn build --all`** (or `tmn build --all <service>...`) runs the existing `tmn build` in each service in turn, in-process, with that service's own config; `--binary` and `--target` pass through, `--outfile` is refused (one path cannot name several outputs). A failed service fails the command after the others are tried.
  2. **`tmn gen infra --target compose`** reads the workspace and each service: its database (from its dependencies), whether it has migrations, Redis, and the variables its env schema declares (loaded with `describeEnv` in production mode; `.env.example` when the app cannot load before `bun install`). It writes `infra/compose.yml`, one `infra/service.Dockerfile` built from the workspace root with `SERVICE_PATH` (so shared packages and the one lockfile are in the image), its `.dockerignore`, `infra/postgres|mysql/init.sql` (one database per service, `broker` when the broker is Postgres) and `infra/.env.example`.
  3. **Migrations run as a job, not at start.** Each service with migrations gets `<service>-migrate` (same image, `tmn db migrate`, `restart: "no"`); the service waits for it with `service_completed_successfully`. Several replicas never race on one migration, and a failed migration stops the deploy before traffic.
  4. **Probes are `/ready`**, in the image (`HEALTHCHECK`) and in compose; `depends_on` waits for the databases' own health checks.
  5. **Secrets are references, never values.** compose uses `${SERVICE_SECRET:?…}` for required ones (compose refuses to start while empty) and `${NAME:-}` for optional ones; `infra/.env.example` lists them. Database URLs are written from `POSTGRES_PASSWORD`/`MYSQL_PASSWORD`; `<SERVICE>_URL` addresses point at the compose service names.
  6. **Only the edge is published.** With a service named `gateway`, only it gets a host port; without one, each service keeps its development port.
  7. **Running it again is safe.** Each file carries a `tmn gen infra` line; a file without it (changed by hand) is skipped unless `--force`. `--target k8s` answers `NOT_YET` (§19: a later 1.x).
  8. **`tmn extract <module>`** checks the boundary first and changes nothing when it fails: another module imports the module's tables or files other than its `service`/`schema`, or the module imports another module. `--check` only reports. Otherwise it makes the service the way `tmn gen service` does (the app's database, no auth, no queue), mounts the module with `tmn gen module`'s code, copies the module's files, and writes `EXTRACTED.md`: the calls and shared events in the app to change, the tables that move, and the data steps (expand, copy, verify, switch, contract). **tmn never moves data** and never deletes the old module: the app keeps working until the owner's cut-over.
- **Checked:** a monolith made with the packed CLI (`tmn new system`, `tmn gen service library`, two resources) → `tmn extract loans` → `tmn doctor --system` clean → `tmn gen infra` → `docker compose up --build --wait`: both migration jobs applied, both services healthy on `/ready`, reads and writes on each service's own database, `/loans` gone from library; each service's own tests pass.
- **Consequences:** M7's build, infra and extraction items are done, and the microservices guide and AI kit skill (`temenos-microservices`) cover the whole path. The 1.x minor release waits for the owner.

## ADR-119: The `Ai` contract, `ai.generate`/`ai.stream`, `@temenosjs/anthropic` and `@temenosjs/openai` (2026-12-17)
- Status: accepted (owner's standing "do what is best for temenos", 2026-12-14; "start 1 and 3", 2026-12-17: "add the most useful new plugins, such as an OpenAI/Anthropic client"). Adds public API: `ai`, `AiError`, the `Ai` contract and its types, `fakeAi` in `temenos/testing`.
- **Context:** apps call models more and more, and each one wires its own SDK client, key, timeout, error mapping and test spies (the AI example does exactly that). The framework already has the pattern for this: a minimal contract, a helper in core, providers as plugins, a fake for tests.
- **Decisions:**
  1. **One small contract.** `AiProvider` = `name`, `defaultModel`, `generate(request)`, optional `stream(request)` yielding `{ type: 'text' }` pieces then one `{ type: 'done', response }`. The request is plain JSON (`model`, `system`, `messages`, `maxTokens`, `effort`, `schema` as JSON Schema, `signal`); the response is `text`, `model`, `stop` (`end` | `length` | `refusal` | `other`) and `usage`. No tools, images or conversation state yet: apps that need them use the SDK directly, and the contract is `@experimental` until more providers ship.
  2. **`ai.generate` with a TypeBox `schema`** sends the provider a cleaned JSON Schema (standard keywords only, objects closed with `additionalProperties: false`) for its structured output, then checks the answer again with `Value.Check`: the model's answer is client input. `output` is typed from the schema.
  3. **One error.** Anything unusable throws `AiError` (an `HttpException`, `503 AI_UNAVAILABLE`) with `reason`: `refused`, `truncated` (schema answer cut by `maxTokens`), `invalid_output`, `timeout`, `failed`. The client never sees provider errors or model text; the cause is reported like any 5xx.
  4. **Defaults that protect cost and latency:** `maxTokens` 4096, `timeout` 2 minutes (one `AbortSignal` passed to the SDK), and on `/metrics` `temenos_ai_requests_total{provider,model,outcome}`, `temenos_ai_tokens_total{provider,model,type}`, `temenos_ai_request_duration_seconds`; a client span `ai.generate` with `gen_ai.*` attributes when tracing is on.
  5. **`ai.stream`** returns an async iterable of text (so `yield*` in a route streams it as SSE) with a `response` promise for the usage. It takes no schema. A provider without `stream` yields the whole answer once.
  6. **Providers use the official SDKs** (`@anthropic-ai/sdk` 1.22, `openai` 7.77): their retries, streaming and error types are better than a hand-written client, and they follow the APIs. Anthropic: Messages API on the beta endpoint for server-side refusal fallbacks (`fallbacks: 'default'`, on by default), `cache_control` on `system` (on by default), `output_config.format`/`effort`, default model `claude-opus-5-5`; input tokens counted with cache reads and writes. OpenAI: Responses API with `store: false`, `text.format` `json_schema` (strict only when every field is required, since strict mode needs that), `reasoning.effort`, default model `gpt-6.2-astra` (the provider's current flagship, checked 2026-12-17).
  7. **Tests:** `fakeAi(answer)` (text, a value sent as JSON, or a function of the request) records `calls` and can queue a refusal, a cut-off or a failure with `next()`. `tmn doctor` reports `ai.*` calls without an Ai plugin as an error, like `payments.*`.
- **Consequences:** `tmn add anthropic|openai`; docs guide "AI models"; AI kit updated. The Redis rate limiter and Prometheus metrics suggested with it already existed (ADR-053, ADR-056), so ADR-120 adds what Prometheus support lacked instead.

## ADR-120: The app's own metrics on `/metrics` (2026-12-17)
- Status: accepted (same approvals as ADR-119). Adds public API: `metrics` (`counter`, `gauge`, `histogram`) and its types; `resetMetrics` in `temenos/testing`.
- **Context:** `/metrics` (ADR-056) serves request rate, latency, errors and process figures, but an app could not add its own (loans opened, books on loan). That is the part of Prometheus support people reach for first.
- **Decisions:**
  1. `metrics.counter(name, { help, labels })`, `metrics.gauge(...)`, `metrics.histogram(..., { buckets })`, defined once at module top level, process-wide (like the built-in figures: each instance serves its own). Typed labels: a metric with labels must get every one of them, and nothing else.
  2. Rules that keep Prometheus healthy, checked at definition: valid names, counters end in `_total`, `http_`/`process_`/`temenos_` are reserved for the framework, no `le` label, ascending buckets (default 5 ms to 10 s). At most 1,000 label sets per metric; new ones are dropped with one warning. Defining the same metric again the same way returns it (modules loaded twice, tests); differently is refused.
  3. A metric without labels shows at 0 before it is used; one with labels shows once it has a value. Histograms have `time(fn)`, which also observes a throw.
- **Consequences:** documented in Operations; the framework's AI figures use the same registry.

## ADR-121: The tenant travels with service calls and broker messages (2026-12-17)
- Status: accepted (owner, 2026-12-17: "go ahead" with the production gap list, items 2 to 4). Implements the multi-tenant half of MICROSERVICES §7. Additive: an optional `tnt` claim in service tokens and a `temenos-tenant` message header; no new export.
- **Context:** a review of 1.2.0 against production systems found that a service call and a message carried the user, the request id and the trace, but not the tenant (ADR-078). Only sagas kept it. In a multi-tenant system the callee or the consumer ran with no tenant: with row-level security it read no rows, with a schema per tenant it hit the wrong schema.
- **Decisions:**
  1. **Calls:** `service()` and `forwarder()` put the current tenant in the service token as `tnt` (validated like any tenant id). The callee sets it as the request's tenant, and `createApp({ tenant })`'s resolver is skipped for that request: the caller vouched for it with the system secret, so a header naming another tenant cannot change it. A gateway resolves the tenant once; the services behind it need no resolver.
  2. **Messages:** `emit`/`send` inside work with a tenant add `temenos-tenant: <tenant>.<HMAC(messageId.tenant:<tenant>)>` with `SERVICE_SECRET` (the user's scheme, ADR-116, with its own prefix so one signature is never valid as the other). The consumer runs each listener with that tenant in its context, so its inbox transaction sets RLS or `search_path` as a request's does. Without a secret the tenant travels unsigned, as the user's id does.
  3. **A tenant that does not check is a dead letter.** Running it as no tenant, or another one, could read or write the wrong tenant's data; falling back is not safe the way falling back to the bare user id is.
- **Not done:** in-process events and jobs still start with no tenant (their outbox rows and job data have no tenant field; a column is a migration for every app). Pass it in the payload and use `withTenant` there, as the multi-tenancy guide says, until a later change adds it.

## ADR-122: Day-one setup of a system (2026-12-17)
- Status: accepted (same approval as ADR-121). CLI and templates; the only runtime change is item 6.
- **Context:** building a three-service sample on 1.2.0, a beginner had to create four databases by hand, wire `brokerPostgres()`, the outbox/inbox/saga tables and the contracts dependency into each service, copy the root `.env` into every `tmn` command's shell, and could not see messages being handled in the log (TEMENOS-FINDINGS 1, 5 to 10, 15).
- **Decisions:**
  1. **`tmn new system [--broker postgres|nats]`** writes `compose.yml` for development (Postgres 17 with `max_connections=300`, NATS 2.12 with JetStream for `nats`) and a `.env` (never committed) with a random `SERVICE_SECRET` and the broker's address; `.env.example` lists the same without the secret. `--broker nats` also sets `broker: 'nats'` in the workspace.
  2. **`tmn gen service`** adds the workspace's broker plugin (`--no-broker` leaves it out), `drizzle(db, { outbox, inbox, sagas })` with the three tables in `schema.ts`, `@<system>/contracts: workspace:*`, a development `.env` (its `.env.example` without what the root gives, empty `*_SECRET` values filled with random ones), a `.env.test` naming `<service>_test`, and a generated test that runs on `memoryBroker()`.
  3. **System settings for a service's own commands.** Every `tmn` command that loads a service's app (`db migrate`, `sagas`, `dlq`, `replay`, `dev` in its folder) gets the root's dotenv values, each service's `<NAME>_URL` and `SERVICE_NAME`, as `tmn dev --all` gives them, below the service's own non-empty dotenv values and the shell. At the root, such a command answers `NO_PROJECT` naming the service folders and `--cwd`.
  4. **`tmn dev --all` prepares local databases** first: for each service, it creates the missing Postgres databases named by `DATABASE_URL`, `.env.test`'s `DATABASE_URL` and `BROKER_DATABASE_URL`, only on `localhost`/`127.0.0.1`/`::1`, then applies the service's migrations to the development and test databases. It never writes a migration (a new service is told to run `tmn db generate` once) and never touches another host. `--no-setup` skips it.
  5. **`tmn db generate`** keeps drizzle-kit's output while showing it, and fails (`COMMAND_FAILED`) when no migration was written and the output does not say the schema is unchanged: drizzle-kit exits 0 when it cannot load the schema. The migration scan no longer warns about an index without `CONCURRENTLY` on a table the same migration creates.
  6. **Runtime:** a consumed message logs one `message handled` line at `info` (topic, id, sending service, listeners, attempt, duration). A plugin all of whose provided contracts a test replaced (`testApp`'s fakes, `overrides`) runs `setup` but not `onStart`, `health` or `onStop`, so a generated test with `memoryBroker()` does not connect to the real broker.
- **Not done:** MySQL databases are not created (only Postgres); findings 2, 4, 11 to 13, 16 to 19 stay open.

## ADR-123: Overload protection: message concurrency, a pause while the database is down, call deadlines (2026-12-17)
- Status: accepted (same approval as ADR-121). Implements MICROSERVICES §9 backpressure (planned, not built in M2) and adds deadline propagation to §3. Additive: `ServiceIdentity.concurrency`, the `x-timeout-ms` header, two `/metrics` gauges.
- **Decisions:**
  1. **At most `concurrency` messages per instance**, across all its subscriptions (`createApp({ service: { name, concurrency } })`, default 5): each holds a database connection for its inbox transaction, and the default pool is 10, so requests keep at least half. A subscription's prefetch is never above it, so deliveries do not sit waiting for a place past their lease. `/metrics`: `temenos_messages_in_progress`.
  2. **The database down pauses consumption.** When a listener fails and the database does not answer a ping within 2 s, the delivery is retried in 5 s without counting toward the dead-letter decision, and the instance closes its subscriptions (not awaited: a close waits for the handler that called it). Every 2 s it pings again and subscribes once it answers; a delivery that slipped in meanwhile goes straight back. A broker counts that delivery as an attempt, so a message that then fails for a real reason may reach the DLQ one try early; that beats an outage of a minute dead-lettering everything in flight. `/metrics`: `temenos_messaging_paused`.
  3. **Deadlines down a chain of calls.** Inside a request, a `service()` or `forwarder()` call gets at most the time the request has left (30 s, or the route's `timeout`): each try's timeout is cut to it, no retry starts after it, and a call with no time left answers `504 SERVICE_TIMEOUT` without being made. The remaining milliseconds go in `x-timeout-ms`; a request carrying it has that as its own deadline when shorter, and a route `timeout` cannot lengthen it. A header from outside can only shorten its own request. Calls outside a request (listeners, saga steps, jobs) keep only their timeout. The plain `http` client is unchanged: its calls can outlive a request on purpose.
- **Rejected:** reading pool usage from the driver (Bun's SQL exposes none), and adaptive concurrency limits (more moving parts than a beginner can reason about; a fixed number shows on `/metrics` and is one option to change).

## ADR-124: Realtime across instances (Redis) and `Last-Event-ID` replay (2026-12-17)
- Status: accepted. Akhil said yes on 2026-12-17 to the realtime plan (Redis provider, then gateway streaming, then WebSockets), and asked for replay if cheap. Extends ADR-084.
- **Public API:** no new exports. `RealtimeProvider` (experimental) gains an optional `recent(channel)` returning the channel's latest messages, oldest first. `@temenosjs/redis`'s `redis()` now provides `Realtime` as well as `Cache`.
- **Decisions:**
  1. **One Redis plugin, both contracts.** `redis()` carries realtime messages over Redis pub/sub, so the one line people already add for a shared cache also makes realtime work on every instance. No option to turn it off (no other `Realtime` provider exists; a second one can make it an option later). The subscriber is a second connection (a subscribed Redis connection runs no other command), opened on the first stream, subscribed per channel and unsubscribed when a channel's last stream closes.
  2. **Replay through `Last-Event-ID`.** `EventSource` already sends the last id when it reconnects. `stream()` subscribes first, then reads `recent()`, and sends the messages after that id that the stream may see (user/tenant filters apply), skipping any already queued live. An unknown or expired id replays nothing (the app refetches; documented). The window is the last 100 messages per channel for 5 minutes, in memory for the default provider and in a Redis list (`RPUSH`/`LTRIM`/`EXPIRE` and `PUBLISH` in one script) for Redis, so a browser that reconnects to another instance still gets what it missed.
  3. **Redis failures never fail a request.** A failed publish is delivered on this instance only and logged (at most every 30 s). Bun's client does not reconnect a closed connection, so the subscriber reconnects itself (250 ms doubling to 5 s), resubscribes every channel and hands its streams what was published meanwhile (from the replay list, after the last id it delivered). `optional: true` with no Redis keeps everything in the process, replay included.
  4. `tmn doctor`'s realtime warning goes away when `@temenosjs/redis` is installed.
- **Verified:** 8 Redis tests against a real Redis (two instances, tenant targeting across instances, replay from another instance, unknown id, the 100/5 min window, a killed subscriber connection reconnecting and filling the gap, unsubscribe on the last close, optional without Redis); 2 more core tests (replay filtered per user, a provider without `recent()`).
- **Not done:** Redis Cluster sharded pub/sub, a replay window option, telling the browser that its gap was too long to replay.

## ADR-125: Event streams and WebSockets through the gateway (2026-12-17)
- Status: accepted (same approval as ADR-124, step 2). Extends ADR-118's gateway. Adds public API: `socketForwarder(name, { url, timeout, path, credentials })` and `SocketForwarderOptions` in `temenos/services`.
- **Context:** `forwarder()` reads the whole answer (with retries and a 3 s limit on the whole call), so an SSE stream through `@temenosjs/gateway` ended in a 504 after 3 s, and an upgrade request lost its `Upgrade` header (hop by hop) and reached the service as a plain `GET`.
- **Decisions:**
  1. **SSE:** a `GET` that accepts `text/event-stream` is passed on as it arrives. The timeout covers only the wait for the service's headers; no retry, no bulkhead slot (a stream is long-lived and would fill it), no circuit breaker. When the browser leaves, the call to the service is aborted, so the service's stream ends too. `Last-Event-ID` passes on like any header, so ADR-124's replay works through the gateway.
  2. **WebSocket:** the gateway adds a `.ws()` route next to each prefix's `.all()`. It opens the service's socket with a service token that names the user the gateway checked (marked as coming from outside, so `internal` routes refuse it), passes the subprotocols on, and pipes messages both ways untouched (the browser side's Bun message handler is replaced so Elysia does not parse text as JSON or numbers first). Closed paths (`internal`, health, docs...) answer 404 as for HTTP. Close codes go through (1005 becomes 1000, a dropped connection 1011). The service's own WebSocket route checks login, role and messages; the gateway checks its rate limit on the upgrade. Up to 64 messages wait while the service's socket opens; it must open within the route's `timeout` (default 3 s).
  3. `socketForwarder` returns route options for `.ws()` so an app other than the gateway plugin can do the same; the part that touches Elysia's socket is in `src/elysia/ws-proxy.ts`.
- **Verified:** gateway tests over real ports: a stream outlives the 200 ms call timeout and carries a published message with the user checked at the edge; the service's stream closes when the browser aborts; a down service answers 503 at once; a socket carries the user to the service and text and JSON both ways, the service's close code reaches the browser, a socket the service refuses is closed (1011), closed paths answer 404, plain HTTP under the same prefix still works.
- **Not done:** sockets to a service answered inside the process (`testSystem` has no address to open; the docs say so), per-message limits at the gateway, HTTP/2 or WebSocket compression settings.

## ADR-126: WebSocket routes with the request rules (2026-12-17)
- Status: accepted. Akhil said yes on 2026-12-17 to a `ws` route that reuses login, roles, rate limits and tenants; this reverses ADR-084's "no WebSocket" (SSE stays the way to push one way). Public API change: two route options for `.ws()` (`channels`, `messageLimit`) and the type `MessageLimitOptions`; `.ws()` itself is Elysia's method on a `routes()` module, now with the behaviour below.
- **Context:** Elysia's `.ws()` already ran the route hooks on the upgrade (a probe showed login, `role` and tenant applied), but: a `public` socket route was refused (route lookups by method did not know Elysia keeps sockets as `WS`), the CSRF origin check skipped upgrades (a `GET`), so any site could open a socket with the user's cookie; message handlers ran with no request context (`currentUser()` was `null`, the database and `realtime.publish` had no app); a message that failed `body` got Elysia's raw validation dump; a throw had no defined answer; nothing limited messages; and shutdown waited for open sockets.
- **Decisions:**
  1. `routes()` installs a wrapper on `.ws()` (`src/elysia/ws.ts`). The upgrade remembers who passed the route's hooks; `open`, `message` and `close` each run in a context of their own with that user, tenant and request id, the app's logger and registry, so everything that works in a request works there.
  2. Lookups by method treat an upgrade `GET` as `WS` (auth, rate limit, CSRF opt-out), so `public`, `rateLimit` and `csrf` options work on socket routes. The CSRF origin check covers upgrades when the login is a cookie (cross-site WebSocket hijacking).
  3. Messages: `body` is checked by Temenos; a bad message gets `{ error: { statusCode: 400, code: 'VALIDATION_FAILED', details: [{ field, message }] } }` and the socket stays open. A thrown error gets the same `{ error }` frame as the HTTP body (a module's `errors()` code, or a bare 500 that is reported and never shows the message). A returned value is sent, as Elysia does.
  4. `messageLimit` per socket, default 100 per 10 s, `false` to turn off: over it, a `RATE_LIMITED` frame and close 1008.
  5. `channels: [loanUpdates]` forwards realtime messages to the socket as `{ event, id, data }`, filtered by user and tenant like a stream, so a socket can replace an `EventSource` without a second channel system; with `@temenosjs/redis` they come from every instance.
  6. Shutdown closes open sockets with 1001 first, like streams.
- **Verified:** 10 tests over a real port (401 without login, 403 without the role, public socket, cross-site cookie refused and same-site allowed, user and tenant in every handler, validation frame, module error and hidden 500, message limit and 1008, channel messages filtered per user from a handler and from an HTTP route, shutdown with 1001 in under 3 s).
- **Not done:** `testApp` helpers for sockets (tests use a real port), replay for socket channels (no `Last-Event-ID` in the WebSocket API; the app refetches on reconnect), typed client (Eden's `.subscribe()` works with the route types but is not documented yet), a module's `errors` narrows the type of what a socket may send, so socket routes go in a module without `errors` (documented).


## ADR-127: Shop retest fixes: saga ends and reasons, one request id per flow, the system's Postgres port, a first migration (2026-12-17)
- Status: accepted. Akhil asked to "fix" the open items of the 1.4.0 retest of the shop sample (TEMENOS-FINDINGS 4, 11, 12, 13, 16, 17, 18, 20 to 23, and the quiet log while the database hangs), standing approval of 2026-12-14 for decisions. Public API additions (no change to what exists): `Saga.onDone(handler)`, `Saga.onUndone(handler)`, `SagaWait.reason`, a fourth type parameter (`FailSchema`, defaulted) on `SagaWaitStepOptions`, and `withEnv(vars, load)` in `temenos/testing`. Amends ADR-114 (saga request ids, failOn reasons) and ADR-122 item 4 (a first migration is written).
- **Decisions:**
  1. **A saga's steps run under the starting request's id**, as `<request id>.saga:<id>:<step>` (the request part cut so the whole stays within the 128 characters an `x-request-id` may have; a saga started by another saga's step keeps the first request's id). Replies are still found by the `saga:<id>:<step>` ending. The saga's own lines (`saga finished`, `saga undone`, failures) carry that request id. So `tmn dev --all --grep <id>` follows one `POST /orders` through every service. No new field in the broker message.
  2. **A `failOn` refusal says why.** The saga's error is `<step>: <event>: <reason>`, where the reason is `failOn: { event, reason(data, input) }` when given, else the event's `reason` or `message` text field, else its data as JSON (up to 300 characters). Before it was `<step>: <event> arrived`.
  3. **`.onDone((input, results, ctx) => …)` and `.onUndone((input, reason, ctx) => …)`** on the saga, one each, set where the saga is defined. Each runs in a transaction with the saga's final `done`/`compensated` state, under the starting request's id, user and tenant; a throw logs, records `retry` in the saga's log and tries again later with the step backoff. `onUndone` does not run for `failed` (an undo gave up: a person decides). Replaces the "no-op first step's undo" workaround.
  4. **Generated resources in an app without auth** (no `@temenosjs/better-auth`, `jwt`, `oauth` or `api-keys` in `package.json`) are `'public'` for all five operations, and their test checks a `400` for an empty body instead of a `401`.
  5. **The system's Postgres port.** `tmn new system --db-port <port>`; without it, 5432 when free on this machine, else the next free one (a message says so). The port is `POSTGRES_PORT` in the system's `.env`, which `compose.yml` publishes (`${POSTGRES_PORT:-5432}:5432`). `tmn gen service` writes database addresses with the system's port (`POSTGRES_PORT`, else the broker database's host and port).
  6. **"Next" steps of `tmn new system`** put `bun install` before the first `tmn` command, as `bunx tmn …` (`tmn` is not on the machine until then).
  7. **A first migration in `tmn dev --all`.** A service whose migrations folder has no `.sql` file gets `drizzle-kit generate --name init` (its own drizzle-kit), then the usual migrate. Every later migration stays a person's `tmn db generate`. On failure the note says to run `tmn db generate` to see why.
  8. **A message stuck on a hanging database is logged.** A message still being handled after 10 s gets the database pinged; when it does not answer, one `warn` (`the database does not answer: messages wait until it does`), and an `info` when a message is handled again. (ADR-123's pause only starts when a handler fails; a paused or hung database makes handlers wait instead.)
  9. **`withEnv(vars, load)`** in `temenos/testing` sets environment variables while `load` runs (an `import()` of a service) and restores them, for `testSystem` with a database per service. Docs show the anonymous `system.<name>.client` and `duplicate(filter)`.
- **Rejected:** a per-service `env` option on `testSystem` (the apps are imported, and read their settings, before `testSystem` sees them); a separate correlation field in broker messages for sagas (more format to version than a request-id prefix); writing migrations from `tmn gen service` (its packages are not installed yet).

## ADR-128: Fixes from a real app: tenants in savepoints, a stopped app starts again, guards before validation, organizations as tenants (2026-12-17)
- Status: accepted. Akhil listed 12 issues from building an app on Temenos and said "do what is best for temenos" (standing approval of 2026-12-14). Public API additions, nothing removed: the `guard` route and module option with the types `RouteGuard` and `GuardContext`; `tenantFromPath(prefix)`, `requireMembership(check)` and `MembershipCheck`; `testApp(app, { auth: 'real' })` and `TestApp.serve(port?)`; `database` in `temenos.config.ts`. Amends ADR-078 (tenancy) and ADR-002 (route options).
- **Decisions:**
  1. **A savepoint sets the tenant too.** `@temenosjs/drizzle` set `app.tenant_id` (and `search_path`) only in the outermost transaction, so a nested `transaction()` and each request of a rollback test ran with the outer transaction's tenant, or none. Now a savepoint reads the current values, sets its own tenant (or clears it when it has none), and puts the outer values back when it is released; a rollback undoes them by itself. Nothing runs when the value is already right.
  2. **A stopped app starts again.** `shutdown()` (from `testApp().stop()`, `app.stop()`) now ends by marking the app to reopen: its next request or `listen()` starts the plugins again (each plugin remembers the app's generation it started in), and crons, jobs, the event relay, broker subscriptions and saga sweeps resume through hooks each registers. Before, `listen()` after `testApp().stop()` served an app whose plugins were stopped and whose `/ready` said `stopping`.
  3. **`guard`** runs in Elysia's `transform`, like `role`: after login and the role check, before `params`, `query` and `body` are validated. It gets `{ request, params, user, tenant }` with the raw params and refuses by throwing. `routes(prefix, { guard })` runs it on every route of the module (a local `onTransform`).
  4. **Organizations as tenants.** `tenantFromPath('/orgs')` reads the segment after the prefix. `requireMembership((user, org) => boolean)` is a guard: `401` to a visitor, `404 NOT_FOUND` to a non-member or a path with no organization, the same answer as for an organization that does not exist.
  5. **Testing.** `testApp(app, { auth: 'real' })` leaves the app's own `Auth` provider in place, and `as(user)` and `{ user }` throw instead of being ignored. `serve(port?)` serves the test app with `Bun.serve` through the same `send` as `request()`, so in rollback mode a browser's requests run in savepoints of the test transaction; `stop()` closes it.
  6. **Packages install for cautious apps.** Every export of every package has a `default` condition next to `import` (drizzle-kit and other `require()` callers could not load `@temenosjs/drizzle/columns`). Dependency minimums are lowered to versions at least 14 days old (an app with Bun's `minimumReleaseAge` could not install 1.4.0), the lockfile holds those minimums so CI tests them, and `scripts/check-dep-age.ts` fails the release when a range allows only versions under 14 days old. `oxc-parser` (CLI only) takes `>=0.150.0 <0.170.0`; moving it out of `temenos` would break `tmn` for every app, and only the CLI loads it.
  7. **CLI.** `database` in `temenos.config.ts` names the folder with `drizzle.config.ts` (another package of a monorepo); `tmn doctor` and `tmn db` read the dialect there and the migrations from its `out`, and run drizzle-kit there. `src/database/schema.ts` exports tables only, by name: `tmn gen resource` adds `export { table } from …`, `tmn gen module` adds nothing (its file has no table yet), and `tmn db generate` stops with `TABLE_NOT_EXPORTED`, printing the line to add, when a module's `*.schema.ts` declares a table that the index does not export.
  8. **Better Auth.** The template and docs say to pass `admin({ defaultRole: 'member' })`; the multi-tenancy guide says when organization invitations need a verified email.
- **Rejected:** a validation-order switch for Elysia's `beforeHandle` (it is Elysia's lifecycle; a separate option is clearer); moving `oxc-parser` to an optional peer (every `tmn` user would have to install it); rewriting old `export *` lines in existing apps (they still work, and `db generate` accepts them).

## ADR-129: `tmn gen infra --target k8s` (2026-12-17)
- Status: accepted (owner, 2026-12-17: "complete the entire list", item 2 "Kubernetes output for `tmn gen infra`"; "do what is best for temenos", "I want it for top product usage"). Implements MICROSERVICES §13's `--target k8s`, the answer to §19 item 3. CLI only, plus one logging change; no public API change.
- **Context:** ADR-118 answered `--target k8s` with `NOT_YET`. Kubernetes is where most production systems run, and the gap review of 1.2.0 listed it. A single app needs it as much as a system.
- **Decisions:**
  1. **Plain manifests as a kustomize base**, applied with `kubectl apply -k` (kustomize is built into kubectl): no chart, no template language, no tool to install, readable in review. `infra/k8s/base/` is regenerated; **`infra/k8s/production/kustomization.yaml` is the user's**: written once and never again (`InfraFile.once`), so replicas, resources, host, TLS and settings live there and survive a regeneration. A `components/gateway-api` kustomize component swaps the Ingress for an HTTPRoute.
  2. **Works in a single app too:** the app's own `Dockerfile`, one Deployment, an Ingress to it; `infra/k8s/secrets/` is added to its `.dockerignore`. `--target compose` stays for systems (`docker run` covers one app). In a system, compose stays the default target.
  3. **Per service:** ServiceAccount (no token mounted), ConfigMap (`NODE_ENV`, `PORT`, `SERVICE_NAME`, `<SERVICE>_URL=http://<service>`), Deployment, Service (port 80 to the named `http` port), HorizontalPodAutoscaler (2 to 10 at 70 % CPU; the Deployment has no `replicas`, so applying never resets the count), PodDisruptionBudget (`maxUnavailable: 1`, `unhealthyPodEvictionPolicy: AlwaysAllow`). Probes: startup and liveness on `/health`, readiness on `/ready`. `preStop` sleeps 5 s (the image has `sleep`; the native sleep action needs a newer cluster) and the grace period is 45 s (5 + the app's 30 s shutdown + margin). Rolling update with `maxUnavailable: 0`. Spread over hostname and zone (`ScheduleAnyway`). Requests 100m/256Mi, memory limit 512Mi, no CPU limit. Pod and container hardening: non-root uid 1000 (the image's `bun` user), read-only root filesystem with an `emptyDir` `/tmp`, no privilege escalation, all capabilities dropped, `RuntimeDefault` seccomp.
  4. **Secrets are never written.** Each service with a database, Redis or a secret/required variable reads a Secret named after it (least privilege: one service cannot read another's database password); a system's services also read `<system>-shared` (`SERVICE_SECRET`, `SERVICE_SECRET_PREVIOUS`, the broker URL). `infra/k8s/secrets/*.env.example` lists the keys; `deploy.sh` creates a Secret from `secrets/<name>.env` when present (git-ignored), otherwise requires it to exist (secret managers). Settings that are not secret go in the overlay with `configMapGenerator` `behavior: merge` (checked to merge into the plain ConfigMap). The databases, Redis and the broker are not generated: in production they are managed services or operators.
  5. **Migrations run as a Job before the rollout**, as in ADR-118 (`tmn db migrate` has no lock, so it must not run in every replica). The Job uses only the service's Secret and inline `NODE_ENV`, so it can run before anything else exists, and carries Argo CD's `PreSync` hook with `BeforeHookCreation`. `deploy.sh` deletes the old Jobs (a Job's template is immutable), applies only `app.kubernetes.io/component=migration` resources, waits for success or prints the failed Job's log and stops, then applies the rest (`component!=migration`) and waits for every rollout. Images are set per deploy by a scratch overlay over the chosen overlay (`<registry>/<service>:<tag>`). SQLite services get one replica, `Recreate`, a PVC and an init container that migrates (a Job could land on another node than the volume).
  6. **Probes do not fill the log:** a request to the `health`, `ready` or `metrics` route that answers under 400 is logged at `debug` (failures as before). Kubernetes calls them every few seconds per pod.
  7. `tmn gen infra` notes a service that has a database plugin but no migration yet (its Job would fail).
- **Verified:** generator tests (system with Postgres, SQLite and gateway services; single app; overlay written once); `kubectl kustomize` of the overlay, with the gateway-api component and a ConfigMap merge; `kubectl apply --dry-run=server` and a real `deploy.sh` against a k3s API server (namespace, Secrets from files, a missing Secret refused, migration Job applied alone with the deploy's image); the generated service image built and run as uid 1000 with a read-only root filesystem, `/tmp` writable and no capabilities: `tmn db migrate` applied, `/health` and `/ready` 200, SIGTERM shut down clean. Pods could not start in this container (nested runtime), so a full rollout on a cluster is left to CI or the owner.
- **Not done:** a Helm chart, NetworkPolicies and a `ServiceMonitor` (all three done in ADR-133); per-service resources in `temenos.workspace.ts` (the overlay does it, MICROSERVICES §13 updated).

## ADR-130: Production hardening: tenants for events and jobs, message size, secrets from files, dashboards and alerts, a load and chaos recipe (2026-12-17)
- Status: accepted. Akhil asked to close the remaining production gaps "for top product usage", not for one app (2026-12-17, with the standing approval of 2026-12-14). Public API additions, nothing removed: `service.maxMessageSize` in `createApp()`; an optional `tenantId` on `OutboxEntry` and `NewOutboxEntry` (the store contract); `QueuedJob.tenantId` in `temenos/testing`; a `tenant_id` column in `outboxTable()` (Postgres, MySQL, SQLite); `NAME_FILE` for every `defineEnv` variable and for `SERVICE_SECRET`, `STORAGE_SECRET`, `ENCRYPTION_KEY`, `METRICS_TOKEN` and `DATABASE_URL`; the files in `temenos/ops/`. Amends ADR-046 (outbox), ADR-078 (tenancy) and ADR-121 (the tenant across services).
- **Decisions:**
  1. **In-process events run in their tenant.** `emit` records the context's tenant; listeners run in it, delivered at once, after a commit, or by the relay's retry. The outbox stores it in `tenant_id`. A table made before the column keeps working: each store asks once whether the column exists (on the caller's own connection, inside its transaction when there is one, so it never waits for a second pool connection), writes and reads without it when missing, and warns once, only when an event with a tenant is stored. Kysely, Prisma and MongoDB stores do the same (Mongo needs no column).
  2. **Jobs run in the tenant they were added in.** Queue providers store one payload and nothing beside it, so the tenant goes in the stored data: an object payload gets a `$temenosTenant` key beside its own fields (an instance still on the old version runs the job as before, with no tenant, instead of breaking during a rolling deploy); any other payload is wrapped. Added only when there is a tenant, so apps without tenants store exactly what they did. The handler gets the payload as given. Crons have no tenant.
  3. **`service.maxMessageSize`** (default 1 MB, the default limit of NATS and Kafka): `emit`/`send` of a larger broker message, headers and encrypted fields included, throws a `TemenosConfigError` at once. Before, such a message stayed in the outbox for ever, refused by the broker on every try, and held back the ordered messages behind it. In-process events and jobs have no limit of their own (the database's).
  4. **Secrets from files.** `NAME_FILE` is read when `NAME` is not set; one trailing newline is dropped; the value is registered as a secret (never logged, never shown in a problem). Both set, an unreadable file and an empty file are problems. `createApp()` fills the framework's own variables the same way before anything reads them. Only declared variables and that fixed list are read, so an unrelated `LOG_FILE` is never taken for a secret.
  5. **`/ready` and `/metrics` do not hang with a dependency.** Health checks now run at once, each within 2 s (a timeout counts as failing: `503`); `/metrics` asks the database and the broker for its figures at once, each within 2 s, and leaves out what does not answer (one warning per figure until it answers again). Found by pausing Postgres under load: both routes hung, so Prometheus saw the instance as down and the load balancer kept sending traffic.
  6. **Status of returned responses.** Logs and `http_requests_total` read the status of a returned `Response` or `status(…)`, not only `set.status`: a route returning `new Response(null, { status: 404 })` was counted and logged as 200.
  7. **Dashboards and alerts ship in the package**, versioned with the metrics: `ops/grafana/temenos.json` (written by `scripts/build-dashboard.ts`), `ops/prometheus/temenos-alerts.yml` with promtool unit tests, and `ops/load/k6.js`, a k6 script whose thresholds are the alerts' limits. A repository test fails when a file names a metric `/metrics` does not serve. Alerts group by the scrape `job` (one per service); thresholds are starting points.
  8. **Load and chaos recipe** (`docs/guides/load-testing.md`): k6 ramp to find one instance's capacity, then one failure at a time (instance killed, database hung, database stopped, broker down, a failing handler, a slow service) with what Temenos does and which alert fires. Each database row was run against two services with a Postgres broker under load.
- **Verified:** promtool `check rules` and `test rules`; the dashboard in Grafana 12.1 against Prometheus scraping two live services under load (no panel errors; screenshots in the PR); alerts `TemenosMessagesRetrying`, `TemenosRestarting` and `TemenosDeadLetters` fired from that run; `docker compose pause postgres` then `/ready` 503 in 2.0 s and `/metrics` 200 in 2.0 s (both hung before); `docker compose stop postgres` then 500 at once and `/ready` 503; k6 script run against the live service.
- **Rejected:** a separate job metadata field in the queue contract (every queue plugin would need a release, and BullMQ and pg-boss would store it in the payload anyway); wrapping every job payload (breaks old instances during a rolling deploy); `X_FILE` for every variable in the environment (reads files nobody meant as secrets); a smaller default message size (256 KB would break apps that work today on NATS).
- **Not done:** database pool and queue depth figures on `/metrics`; a statement timeout for database queries (a hung database holds requests until the request timeout); a Kubernetes `PrometheusRule` file (the YAML's `groups` drop into one).

## ADR-131: Several Auth providers in one app; API keys with several prefixes, tenants, scopes and data (2026-12-18)
- Status: accepted. Found by Pageloom (people sign in through Better Auth, scripts call with `sk_test_…`/`sk_live_…` keys bound to a workspace); built for any product with a browser login and an API (Akhil, 2026-12-18, with the standing approval of 2026-12-14). Public API additions, nothing removed: `AuthProvider.claims`, `AuthSession.tenant`; in `@temenosjs/api-keys`: `prefix: string | string[]`, `find(hash, { prefix })`, `ApiKeyRecord` `id`/`tenant`/`scopes`/`data`, `ApiKey`, `ApiKeyLookup`, `currentApiKey()`, `apiKeyOf(user)`, `requireScope()`. Amends the "one provider per contract" rule (ADR-018) for `Auth` only.
- **Decisions:**
  1. **`Auth` takes several providers.** Every other contract keeps one (two mail providers would be a coin toss); signing in is different: a product has a browser login and machine credentials at once. The registry chains them in the order the plugins were added. `tmn add` no longer refuses a second Auth plugin.
  2. **A provider may claim a request.** `claims(request)` says the request carries this provider's own credential (an API key with its prefix, or any `X-API-Key`). The first provider that claims a request answers alone, even with `null`: a revoked key with a valid cookie beside it is `401`, never the cookie's user, so a caller always knows which credential was used. Providers without `claims` (Better Auth, OAuth, JWT) are asked in order after that, and the first session wins. Picking by header alone in core was rejected: only the provider knows its credential's shape (a JWT and an API key both come as `Bearer`).
  3. **Roles, guards and CSRF per provider.** `roles()` is asked of the provider that found the user. The CSRF checks follow the provider that answers: a request an API key answers carries its own credential, so a cookie beside it gives no ambient login to ride and the check is skipped; a cookie login is checked as before.
  4. **A credential may belong to a tenant** (`AuthSession.tenant`). The request then works for it (`currentTenant()`, tenant-scoped tables), and when `createApp({ tenant })` finds another tenant in the request (`tenantFromPath`), the request is `403 TENANT_MISMATCH`. In core, not in the plugin, so any provider (an organization-bound token) gets the same rule, and no app can forget the check.
  5. **API keys:** `prefix` takes a list; the longest match wins (`sk_test` before `sk`), and `find` is told which matched, so test and live keys can be told apart or kept in different tables. A prefix is letters, digits, `_` and `-`. The record's `id`, `tenant`, `scopes` and `data` (typed by the app: `apiKeys<Data>()`) come to the request as a frozen `ApiKey`: `currentApiKey()` in a handler, `apiKeyOf(user)` in a guard. It rides on the user object under a symbol, so the app's `AuthUser` type does not change and a copy of the user (a service token) does not carry it; the tenant goes on through the token as before (ADR-121). `requireScope(...)` is a guard: `403 MISSING_SCOPE` for a key without every scope; a user who signed in another way passes, since scopes limit keys, not people.
- **Verified:** core tests with a cookie provider and a key provider (order, a claim is final, roles, CSRF, the tenant set and the mismatch); api-keys tests (three prefixes, the lookup told the prefix, data, scopes, tenant against `tenantFromPath`); a real Better Auth instance and API keys in one app (sign-up cookie and key on the same routes, role routes, another workspace refused, a bad key with a good cookie refused, CSRF); `tmn add jwt` then `tmn add oauth`.
- **Not done:** scopes and a tenant column in the `tmn add api-keys` table (the app's `find` maps its own columns); a cache in front of `find`.

## ADR-132: Database pool, timeouts and queue depth on `/metrics`; a statement timeout by default; the alert rules as a `PrometheusRule` (2026-12-18)
- Status: accepted. Closes the "Not done" list of ADR-130. Akhil asked for the remaining production gaps, for top products in general (2026-12-18, with the standing approval of 2026-12-14). Public API additions, nothing removed or changed: optional `DatabaseProvider.pool()` and `DatabaseProvider.timeout(error)`, optional `QueueProvider.depth(job)`, the types `DatabasePool` and `JobDepth`, the error code `DATABASE_TIMEOUT`, `kysely(db, { pool })`, and `temenos/ops/prometheus/temenos-rules.yaml`. Amends ADR-056 (metrics), ADR-130 (ops files) and DESIGN §14 (optional contract methods).
- **Context:** a pool too small, or one slow query holding connections, is the most common way a healthy app falls over under load, and nothing showed it: `/metrics` had no database figures and new apps set no statement timeout, so a hung query held its connection (and the request) until the request timeout, and then kept running in the database. Jobs piling up were invisible too. Kubernetes users had to wrap the alert rules in a `PrometheusRule` by hand.
- **Decision:**
  1. **What core measures itself, for every driver.** `transaction()` times how long the outermost transaction waited for its connection and `BEGIN` (`temenos_db_transaction_wait_seconds`, histogram) and counts the open ones (`temenos_db_transactions_open`). This is the one saturation signal that needs nothing from the driver, so it works on Bun's `SQL` (the default), which keeps no counters.
  2. **What the driver tells, when it does.** `DatabaseProvider.pool()` returns `{ max, open, idle, waiting }`, each optional, read from the driver's own counters on each scrape (never a query). Drizzle reads node-postgres and Neon (`totalCount`/`idleCount`/`waitingCount`), mysql2 (its connection queues) and the `max` of Bun's `SQL` and postgres.js, through Drizzle's session (a `database()` wrapper binds functions, and Bun's client is one). Kysely cannot hand its pool out, so `kysely(db, { pool })` takes it. Prisma and MongoDB keep their pools private: they show only the core figures. Lines: `temenos_db_pool_max`, `temenos_db_pool_connections{state=busy|idle}`, `temenos_db_pool_waiting`; a figure the driver does not tell is left out, not shown as 0.
  3. **Timeouts answer 503, not 500.** `DatabaseProvider.timeout(error)` says `'statement'` (Postgres 57014 / 55P03, MySQL 3024 / 1205, MariaDB 1969, MongoDB 50, a Prisma driver error with those codes) or `'connection'` (node-postgres "timeout exceeded when trying to connect", Bun's `ERR_POSTGRES_CONNECTION_TIMEOUT`, Prisma P2024, MongoDB's wait-queue timeout). The error handler answers `503 DATABASE_TIMEOUT` with `Retry-After: 1` (the app is overloaded, not broken, and a client may retry), logs a warning and counts `temenos_db_timeouts_total{kind}`; failed job runs are counted the same way. It runs after the constraint classifier, so a violation still wins.
  4. **A statement timeout by default, where the client is made.** The generated `db.ts` sets `max: 10`, `statement_timeout: 30 s` and `idle_in_transaction_session_timeout: 60 s` (Bun's `connection` startup parameters; node-postgres options for Kysely and Prisma, plus a 5 s wait for a connection); MySQL gets `connectionLimit: 10` and a note (mysql2 has no per-connection startup SQL that is safe to add). The framework does not set it per transaction (`SET LOCAL` costs a round trip on every transaction and misses queries outside one). In production the Postgres Drizzle plugin reads `statement_timeout` once at start and warns when it is 0. Migrations run through drizzle-kit on their own connection, so they are not cut off.
  5. **Queue depth.** `QueueProvider.depth(job)` returns `{ waiting, delayed?, active?, failed?, oldestAt? }`, read on each scrape within 2 s (ADR-130's limit) for every registered job, all at once; a queue that fails or hangs leaves its own lines out and logs once. BullMQ: `getJobCounts` (wait + prioritized, delayed, active, failed). pg-boss: `getQueue` (counts refreshed by its monitor). SQS: the approximate attributes. RabbitMQ: `checkQueue` of the job's work queue (delayed jobs share the delay ladder). No queue plugin: the in-memory timers, with `oldestAt`. Core also counts runs on this instance (`temenos_jobs_handled_total{queue,outcome}`, `temenos_job_duration_seconds{queue}`). The label is `queue`, not `job`: Prometheus owns `job` (the scrape job) and would rename ours to `exported_job`.
  6. **Alerts and dashboard.** New rules `TemenosDatabasePoolExhausted`, `TemenosDatabaseConnectionWait`, `TemenosDatabaseTimeouts`, `TemenosJobsPilingUp`, `TemenosJobsLate`, `TemenosJobsFailing`, with promtool tests; dashboard rows Database and Jobs. `ops/prometheus/temenos-rules.yaml` is the same rules as a `monitoring.coreos.com/v1` `PrometheusRule`, generated from `temenos-alerts.yml` by `scripts/build-prometheus-rule.ts`; a test keeps them equal (text and parsed). The Kubernetes and Helm output (ADR-133) can ship it from the package.
- **Verified:** core tests with fake providers; real drivers: Bun's `SQL`, node-postgres and postgres.js answer 503 on a statement past `statement_timeout`, node-postgres' and mysql2's pools report exact figures, MySQL `max_execution_time`, Prisma (`set local statement_timeout`) and MongoDB (`maxTimeMS`) map to `'statement'`; BullMQ on Redis, pg-boss, ElasticMQ and RabbitMQ report depth; `promtool test rules` passes all old and new rules.
- **Rejected:** a framework-wide `database.statementTimeout` option applied with `SET LOCAL` in every transaction (a round trip each time, and queries outside a transaction escape it); probing the pool with `reserve()` on each scrape (takes a connection from a pool that may be exhausted); patching Bun's `SQL` to count queries (its internals are not ours); per-instance sums of queue depth (each instance reads the same queue: the alerts use `max by (queue)`).

## ADR-133: Kubernetes, round two: a Helm chart, NetworkPolicies, the Prometheus operator (2026-12-18)
- Status: accepted (owner, 2026-12-18: "lets release after major updates are done", in answer to the plan whose item 3 is "Helm charts and network policies for the Kubernetes output, and a full rollout on a real cluster"; standing "do what is best for temenos", 2026-12-14). CLI only: `tmn gen infra --target helm`; no public API change. Amends ADR-129 ("Not done").
- **Context:** ADR-129 left out a Helm chart, NetworkPolicies and a `ServiceMonitor`, and was never rolled out on a cluster that runs pods. Many teams deploy everything through Helm (or Argo CD/Flux Helm releases), and a security review asks who may call each service.
- **Decisions:**
  1. **`--target helm` is a second target, not a replacement.** The kustomize output stays the default (no tool, readable); the chart deploys the same objects with the same hardening. Its templates are the same text for every app (`range .Values.services`); what a system is made of is in the generated `values.yaml` (per service: `edge`, `secret`, `migrate: job|init|none`, `config`, SQLite `persistence`); `infra/helm/values.production.yaml` is the user's (written once). Per-service `resources`, `autoscaling`, `replicas`, `config`, `podAnnotations`, `podLabels` override the chart-wide values. Resources keep the service names (the settings hold `http://<service>`), so one release per namespace. `image.registry` and `image.tag` are required, with a message naming `deploy.sh`.
  2. **Migrations are a `pre-install,pre-upgrade` hook Job** with `before-hook-creation` (the last run keeps its logs): a failed one fails the release before any pod changes, and Argo CD maps it to `PreSync`. `deploy.sh` creates the Secrets (as in ADR-129), then `helm upgrade --install --wait`. Pods carry a checksum of their settings so a settings change rolls them. SQLite PVCs carry `helm.sh/resource-policy: keep`.
  3. **NetworkPolicies, ingress only.** Each server pod takes traffic on `http` from the system's own pods (`part-of`), from the namespace Prometheus runs in (`kubernetes.io/metadata.name: monitoring`, the label every namespace has), and, for the edge only, from anywhere (ingress controllers and Gateways live in their own namespaces). Egress stays open: databases, brokers and outside APIs differ per cluster, and a wrong egress rule takes production down. kustomize: a `network-policies` component, on in newly written overlays only (an existing overlay is the user's and may have Prometheus elsewhere); Helm: `networkPolicy.enabled: true`.
  4. **The Prometheus operator is opt-in** (its CRDs must exist): kustomize component `prometheus-operator`, Helm `serviceMonitor.enabled` / `prometheusRule.enabled`. One `ServiceMonitor` selects every service's Service; `jobLabel: app.kubernetes.io/name` makes each service its own `job`, which the alerts group by. The bearer token is `METRICS_TOKEN` from the shared Secret (a single app: its own Secret, now read with `optional: true` when it has no other secret, and its `.env.example` always written). The `PrometheusRule` is `ops/prometheus/temenos-alerts.yml`'s `groups` as written, read from the package at generation time (Helm: `files/temenos-alerts.yml` through `.Files.Get`, so the alerts' own `{{ $labels }}` is not templated), so the alerts never drift from the shipped file.
  5. **Fixed:** the SQLite init container that runs `tmn db migrate` had no `DATABASE_URL` (it is in the ConfigMap, which the migration does not read); it now gets the file's address inline. Found by the first real rollout.
  6. `build.sh`, the `secrets/*.env.example` files, `.gitignore` and the Secret part of `deploy.sh` are shared by both targets; a single app's `.dockerignore` gets `infra/<target>/secrets/`.
- **Verified:** generator tests (system and app; the chart rendered by `helm lint`/`helm template` in CI, every option, the hook, the alerts unchanged); `kubeconform -strict` with the operator CRD schemas for both outputs, Helm 3 and 4. On real kind clusters (this container: `restrict_oom_score_adj` and `failCgroupV1: false`): a Postgres service, a SQLite service and a gateway built with `build.sh` and deployed with each `deploy.sh`; a Helm upgrade under constant traffic answered all 8,300 requests to the replicated services (the SQLite service, one replica with `Recreate`, missed 4 while replaced); a failing migration stopped the release with every pod still on the previous version; `ServiceMonitor` and `PrometheusRule` accepted by the API server with the operator's CRDs; on a Calico cluster, from another namespace only the gateway answered, the `monitoring` namespace reached `/metrics` with the token, and services still called each other.
- **Rejected:** a chart per service (a system deploys and rolls back as one release); generating the chart's templates per system (the same text everywhere is easier to review and to fix); default-deny egress; turning NetworkPolicies on in existing overlays; a library chart published to a registry (one more thing to version; the chart is generated next to the code).
- **Not done:** ~~a kind rollout job in CI~~ (done 2026-12-18: CI job `k8s`, `bun run k8s:smoke`, see below); the operator itself was not run here (its images come from a registry this environment cannot reach), so scraping through it is untested beyond the API server accepting the objects and `/metrics` answering from the `monitoring` namespace.

- **Amendment (2026-12-18), the CI job `k8s`:** `scripts/k8s-smoke.sh` (`bun run k8s:smoke`) keeps this output working: every package packed, a system written by the packed `tmn new system` (catalog on Postgres, loans on SQLite, the gateway as the edge, each with `ops.metrics` on and a resource with its migration), its images built with the generated `build.sh` and loaded into a kind cluster (Postgres runs in the cluster; the Prometheus operator's CRDs are installed so the `ServiceMonitor` and `PrometheusRule` reach the API server). `--target k8s` with its `deploy.sh`, then `--target helm` with its `deploy.sh` in a new namespace and new databases; each checks the migration Job, every rollout and Ready pod, `/ready` and the migrated tables from the system's own pods, that another namespace reaches only the gateway, and that the `monitoring` namespace reads `/metrics` with the token (401 without). Then a Helm upgrade to a new tag while a client calls the gateway the whole time (no failed request) and a release whose migration fails (the Deployment keeps its generation and image). Probes are one-off pods from the service image (bun is all they need), with the labels that decide what the policies let through. kindnet enforces NetworkPolicies on CI runners; `K8S_SMOKE_CNI=calico` and `K8S_SMOKE_KIND_PATCHES=1` cover containers where it does not or where kind needs the cgroup v1 settings. Not in release.yml (the release test copies only the gates and e2e); not a required check until the owner adds it.

## ADR-134: `runWithContext()` and `currentRequest()` in the public API; `defineEnv` reads `t.Boolean()` and `t.Number()` from strings (2026-12-18)
- Status: accepted (owner, 2026-12-18, from Pageloom's report: "export it from the public API", "export `currentRequest()` returning `{ id, ip }`"). Public API additions only (minor).
- **Context:** Every "outside a request" error told scripts and tests to wrap their code in `runWithContext()`, which was internal. Even exported as it was, it would not have helped: the internal one makes a bare context that belongs to no app, so `cache`, `mail`, `transaction()` still could not find a provider. Separately, the audit log of a real app needs the request id and client address; Temenos keeps both but only showed them in logs and error bodies, so apps copied them with a hook of their own.
- **Decisions:**
  1. **`runWithContext(app, fn)` / `runWithContext(app, { user, tenantId, requestId }, fn)`**, always async. It takes the app (or a `testApp()`), runs `fn` as work of that app exactly like a job (`runBound`: its registry, logger, user, tenant; in a rollback test it joins the test's transaction) and starts the app's plugins first if nothing has (the same start a first request makes: an internal request that the request log and `/metrics` leave out). The app does not listen, and crons and job workers do not start. The internal `runWithContext(init, fn)` keeps its name inside `src/context`; the public one lives in `src/app`. The errors now say `runWithContext(app, fn)`.
  2. **`currentRequest(): { id, ip } | null`** (type `CurrentRequest`). `id` is the request id (a job's or listener's own id outside HTTP). `ip` is read the way the rate limit reads it (`security.trustProxy`), only when asked, and is `null` where there is no client (jobs, listeners, scripts, in-process test requests). `null` outside any context, like `currentUser()`.
  3. **`defineEnv`:** a variable is always a string, so a value that fails the schema is converted once (TypeBox `Value.Convert`) and checked again: `t.Boolean()` takes `true`/`false`/`1`/`0`, `t.Number()`/`t.Integer()` a numeric string. Anything else still fails with the same message. `t.BooleanString()` and `t.Numeric()` keep working.
- **Kept:** a bare number `Duration` stays seconds (it is the type's documented meaning since 0.3.0; making it milliseconds would silently change every app's timeouts and TTLs). Use a string with a unit (`'500ms'`, `'10s'`) when in doubt.
- **Rejected:** exporting the internal `runWithContext(init, fn)` (no app, so it fixes the error message but not the script); starting the app's `onStart` hooks for a script (they start crons, job workers and signal handlers); a `request` object with headers or the user agent (the audit need is id and address; more can be added later without breaking).

## ADR-135: Sagas track steps by name; in-flight runs survive a change of steps (2026-12-19)
- Status: accepted. From the 1.6.0 shop retest (Akhil asked for the retest and its fixes before 1.7.0, with the standing approval of 2026-12-14). Public API additions only (minor): optional `SagaRecord.stepName` and `SagaRecord.ran`; `@temenosjs/broker-postgres` gains the optional `logger` setting, `PostgresBroker.connectionClosed()` and the `BrokerLog` type. Amends ADR-114 (sagas) and ADR-127 (step request id).
- **Context:** A run stored only the position of its step (`step: 1`), and its correlated request id ended in that position (`…saga:<id>:1`). Deploying the saga with a step removed while an order waited shifted every position: the reply was taken as another step's (or dropped), the order sat until its timeout, and the undo walked positions of the new definition, so it refunded a charge the run never made and never released the reserved stock. Nothing warned.
- **Decisions:**
  1. **Steps by name.** A run keeps `stepName` (the step being run, waited on or undone) and `ran` (steps whose `run` finished and are not undone, in order). `step` stays, as the position in the saga as it is now, for display. The next step is the first step of the current definition after the last step in `ran` that still exists, skipping any that ran: an added step runs in runs that have not reached it; a removed one is skipped.
  2. **Undo walks `ran`, last first**, not positions. A failed or refused step is not in it (its work did not happen); a step waiting at a timeout is (its work was asked for). A step taken out of the saga after it ran cannot be undone: logged as an error and as a `failed` log line ("no longer in the saga: its undo did not run"), and the undo carries on with the rest.
  3. **A run waiting on a removed step is undone**, with the reason in its error, since its reply has nowhere to go. A run about to run a removed step goes on with the next one, with a warning.
  4. **Detection.** When a saga attaches, each instance lists the in-flight runs of it and warns about those whose step or `ran` names steps that are no longer in the saga, and moves on the waiting ones (3).
  5. **Request id `<request>.saga:<id>:<step name>`**, as the docs already said. A reply whose id names a position (a run from 1.6) is still taken: it is this step when the run waits on this step (1.6 logged the step name with `waiting`) or the position names it.
  6. **Runs stored before 1.7** have no `stepName`/`ran`: they are read the way 1.6 ran them (`ran` = results' keys while running, plus the waited step from the log while waiting; positions up to `step` while undoing). No migration: the record is stored whole as JSON by every store.
  7. **A waiting run's timeout is armed when it is seen** (also after a restart), not only at the next sweep.
  8. **broker-postgres logs its connection.** Bun's `sql.listen()` reconnects by itself and prints a plain-text `bun:sql LISTEN "<channel>" failed, retrying: …` with `console.warn`. While a broker runs, those lines for its own channel go to the app's logger instead (one `warn` "broker lost its connection to Postgres; reconnecting" per outage, then `debug`); every other console line is printed as before. The `SQL`'s `onclose` with an error also marks the outage. The LISTEN's `onlisten`, called after each reconnect, logs `info` "broker reconnected to Postgres" with `downMs`.
- **Rejected:** storing a copy of the step list per run and running the old plan (the old steps' code is gone after a deploy); failing every in-flight run whose saga changed (adding a step is the common change and is safe); a new column in the saga tables (the record is JSON; no migration for users); muting Bun's line without logging (the outage would leave no trace).

## ADR-136: WebSocket apps made simple: rooms, presence, catch-up, a browser client, `t.socket()` and `tmn gen socket` (2026-12-19)
- Status: accepted. Akhil asked (2026-12-19): "it should be very easy for the user to create web sockets chat apps", then "not only chat app, any app of that sense web sockets should be simpler". Decided under the standing approval of 2026-12-14 ("do what is best for temenos"). Public API additions only (minor): `realtime.join`, `realtime.leave`, `realtime.online`, `PublishOptions.to.room`, `PublishOptions.skipSender`, `StreamOptions.room`, the `presence` WebSocket route option, `memoryPresence`, the `RealtimePresence` type and `RealtimeProvider.presence?`, `RealtimeMessage.from?`, `TestApp.socket` with `TestSocket`/`TestSocketOptions`, the `temenos/client` entry (`connectSocket` and its types), `tmn gen socket`. Amends ADR-124 (Redis realtime) and ADR-126 (WebSocket routes).
- **Context:** ADR-126 gave sockets logins, checks, limits and static `channels`, but every chat, auction, game or shared board still had to build the same parts by hand: per-room delivery (a channel reached every socket), who is online across instances, the browser's reconnect and catch-up (ADR-126 had no replay on sockets), and a way to test a socket (tests opened raw sockets on a port).
- **Decisions:**
  1. **Rooms are a delivery target, not a new kind of channel.** `realtime.publish(channel, data, { to: { room } })` goes to the provider channel `<name>@<room>`; a socket that called `realtime.join(room)` listens to `<name>@<room>` for each of the route's `channels`. Providers route on the string and need no change; the frame's `event` is still the channel name. `realtime.stream(..., { room })` listens to a room too.
  2. **Rooms are per tenant:** the provider key is `<tenant>/<room>` when there is a tenant (the socket's at join, `to.tenantId` or the current tenant at publish). A room is 1-200 characters, no control characters.
  3. **`join`/`leave` find their socket from the async context** (like `currentUser()`), not from the Elysia `ws` object, so Elysia's types stay untouched and services called by a handler can join. Outside a socket handler they throw a config error. Closing a socket leaves its rooms.
  4. **Presence is opt-in per route (`presence: true`)** because it writes to Redis on every join. Entries are per connection with a TTL (60 s, refreshed every 20 s by each instance), so a crashed instance's users drop off by themselves; a user is announced (`presence` frame `{ room, userId, online }`) on their first live connection and their last leave, not per tab. Only logged-in sockets count. Contract: optional `RealtimeProvider.presence { add, remove, list }`; the in-process provider and `@temenosjs/redis` implement it (Redis: a sorted set of users per room scored by their latest expiry, and a sorted set of connections per user and room, both with TTLs, updated by Lua). A route with `presence: true` and a provider without it gets an error frame.
  5. **Message ids are UUIDv7** (time-ordered), so a socket that reconnects with `?lastEventId=` is sent every kept message newer than that id, for each channel and room it listens to (the kept window is unchanged: 100 per key, 5 minutes). SSE keeps `Last-Event-ID` by position.
  6. **`skipSender`** marks the message with the sending socket's id (`RealtimeMessage.from`); that socket drops it.
  7. **A value returned from `open` is sent**, like one returned from `message` (the newcomer's first state).
  8. **`temenos/client`** is a dependency-free browser build (`--target browser`): `connectSocket(path)` reconnects with backoff and jitter, queues sends while away (100), sends `lastEventId`, and splits frames into `on(event)` (realtime), `onMessage` (handler returns), `onError` (`{ error }`), `onStatus`. A channel passed to `on` types the data through a type-only import.
  9. **`t.socket(path, { user })`** starts the app on a free port (closed by `stop()`), logs in through the test login, and `next(event?)` takes frames once: with an event, the data of the next realtime frame of it; without, the next other frame.
  10. **`tmn gen socket <name>`** writes a channel, `<name>.socket.ts` (rooms, presence, message limit, an `/online` route) and a passing test, and registers the route; it adds to the module when it exists.
- **Rejected:** a separate `defineRoom()` (rooms would duplicate channels and their schemas); methods on Elysia's `ws` object (patching or augmenting Elysia's class); presence on every socket (a Redis write per connection for apps that never ask who is online); filtering room messages on each socket instead of per-room provider channels (every socket of a channel would receive every room's traffic); Bun's own `ws.subscribe` topics (one instance only, no tenant scoping, no catch-up); a request/reply id protocol in the client (a returned value already answers; can come later without breaking).

## ADR-137: `job(..., { onFailure })` runs once when a job's last try fails; `tmn` workers answer in a file (2026-12-19)
- Status: accepted. From Pageloom running on 1.7.0 (three open issues, raised by Akhil; standing approval of 2026-12-14). Public API additions only (minor): `JobOptions.onFailure`, `JobOptions` takes the payload type, the `JobRun` type, an optional second argument of the `QueueProvider.process` handler, and `FakeQueue.run(job, { attempt })`.
- **Context:** (1) A job that fails every try left no hook: Pageloom's generation jobs stayed `running` after the last unexpected failure, waiting for a cleanup sweep. (2) `tmn openapi --out` failed with "Unterminated string" on a 1.1 MB document: the inspect worker wrote its answer to a pipe and called `process.exit(0)`, which cut the pipe off after about 690 KB. (3) Two requests with one `Idempotency-Key` on an `idempotent: false` route were reported to get 409 before 1.7.
- **Decisions:**
  1. **`onFailure(payload, error)`** in `job()` options. It runs once, when the last try (`retry.attempts`) throws, in the worker, in the tenant the job was added in, before the error goes back to the queue (which then records the job as failed). Its own error is logged (`job onFailure failed`), never thrown. A `warn` "job failed for good" is logged with the attempts.
  2. **The queue says which try it runs.** The `process` handler takes an optional second argument `{ attempt }` (1 = first try). The framework compares it with the job's `retry.attempts`; providers keep deciding whether to retry. BullMQ: `attemptsMade + 1`; pg-boss: `retryCount + 1`; SQS and RabbitMQ: the `attempt` they already carry in the message; the in-memory queue: its own counter. A provider that passes nothing still works and never triggers `onFailure` (no breaking change for third-party queues). The queue contract suite checks `[1, 2]` for a job that always fails with 2 attempts, and skips when the provider reports nothing.
  3. **Tests:** `t.queue.run(job, { attempt: 3 })` runs the recorded jobs as that try.
  4. **The inspect worker answers in a file.** `tmn` names a temporary file in `TMN_ANSWER_FILE`; the worker writes the whole JSON there with `writeFileSync` before it exits, and `tmn` reads and deletes it. Without the variable the worker still prints the marked line.
  5. **Idempotency:** not reproduced on 1.7.0 (in-process, over a real port, in production mode, with a guard, a tenant from the path, path params and a body limit). The code that reads the route's mark has not changed since 0.3. A test now sends two requests with one key at once to an `idempotent: false` route and expects both to run.
- **Rejected:** a separate `onAttemptFailed` hook (the error tracker and logs already see each failure); asking providers for a "final" flag (the attempt number is simpler to report and the framework already knows `retry.attempts`); writing the worker's answer in chunks to the pipe and waiting for drain (a file cannot be cut off, and the app's own output can no longer mix with it).

## ADR-138: WebSockets at scale: channel messages through Bun topics, slow sockets cut off, socket messages within `bodyLimit`; SSE replay sends a message once (2026-12-19)
- Status: accepted. From the WebSocket load test round on 1.7.0 (Akhil asked for it on 2026-12-18, with the standing approval of 2026-12-14). No public API change; two defaults change (minor): the largest socket message and how much may wait for a slow socket. Amends ADR-124 (replay) and ADR-126 (WebSocket routes).
- **Context:** Three instances behind Redis took 20,000 sockets and 400,000 channel frames a second with nothing lost, but the round found three problems. (1) A socket whose client stops reading (a phone that loses signal, a frozen tab) kept every message sent to it in server memory: Bun queues 16 MB per socket, then drops messages silently. 500 such sockets took one instance from 89 MB to 8.3 GB. Server-Sent Events already cut a client off after 256 unread messages. (2) Each channel message cost a JavaScript call, a filter and a `JSON.stringify` per socket; one instance saturated near 200,000 frames a second with p99 delivery of several seconds. (3) An SSE client reconnecting with `Last-Event-ID` sometimes got one message twice (8 in 11,500 reconnects): Redis answered the history read before the pub/sub connection delivered the same message live, and the live copy was not recognised.
- **Decisions:**
  1. **Channel messages go through Bun's topics.** Each socket of a route with `channels` subscribes to up to four topics per channel: the channel, the channel with its user, with its tenant, and with both. A message goes to the one topic of its `to` (none, user, tenant or both), so the user and tenant rules are those of `realtime.stream`. One subscription to the Realtime provider per server and channel, shared by its sockets and ended by the last to close; Bun sends to every subscriber in native code. Topic names start with `temenos:realtime:` and hold the parts as JSON, so ids cannot collide with a topic the app subscribes to itself. When no Bun server is at hand, the socket subscribes on its own as before.
  2. **A socket with more than 1 MB waiting to be sent is closed** (Bun's `backpressureLimit` with `closeOnBackpressureLimit`, set app-wide unless the app set them). The client sees the connection end (1006) and reconnects; the docs already say to refetch on reconnect. A single large send is still accepted when the socket is not behind. The per-socket path of (1) applies the same limit itself and logs "realtime client is not reading".
  3. **A socket message larger than the app's `bodyLimit` (1 MB by default) closes the socket with 1009** instead of being read (Bun's default was 16 MB): a socket is held to the same size as a request body.
  4. **SSE replay remembers what it replayed** and drops the live copy of the same id.
  5. **A load harness lives in `tools/load`** (an app over Postgres and Redis with a socket, a stream and resource routes; k6 HTTP and WebSocket scripts; a Bun socket client for tens of thousands of sockets, since one k6 process tops out near 3,000 sockets on 4 cores; an SSE replay checker). The app package ships `ops/load/k6-ws.js` next to `k6.js`.
- **Rejected:** a per-socket queue in JavaScript (the same cost per socket that (1) removes); logging every 1006 close as a slow reader (a dropped network looks the same); `Last-Event-ID`-style replay on sockets (a socket reconnects to refetch; out of scope for a fix round).

## ADR-139: A status the handler chose always wins, `200` on a POST included (2026-12-19)
- Status: accepted. From Pageloom (a POST validate route that sets `set.status = 200` answered `201`), raised by Akhil. No public API change; one documented limit of ADR-005 (finding 3) is lifted (patch).
- **Context:** Elysia starts every request with `set.status = 200`, so `responseDefaults` could not tell a handler that chose `200` from one that chose nothing, and turned both into `201`. `status(200, value)` was turned into `201` the same way. The docs said "a handler cannot force `200` on a POST". A POST that only checks or searches something is a normal route and should be able to answer `200`. The idempotency replay inherited the limit (a chosen `200` was stored and replayed as `201`).
- **Decisions:**
  1. **For POST and DELETE requests only**, an `onRequest` hook turns `set.status` into an accessor that notes a write (in a `WeakSet` keyed by the request's `set`). A write by the handler or a hook before it is a choice. A global `afterHandle` hook closes the window, because Elysia's response validation, which runs after `afterHandle`, writes the status it validated (`200`) on every route with a `response` schema. A route's own `afterHandle` that sets exactly `200` is therefore not seen (any other status still wins as before). Other methods pay one empty `WeakSet.delete` per request.
  2. **`responseDefaults` leaves a chosen status alone**, `200` included, and also a `status(code, value)` answer. Otherwise it behaves as before: a POST that chose nothing answers `201`, a DELETE that chose nothing and returned nothing answers `204`, and a `Response` is never touched.
  3. **Idempotency** stores and replays the status that went out, so a chosen `200` is replayed as `200`.
- **Rejected:** comparing `set.status` with `200` (what the old code did; it cannot see the choice); a route option such as `{ status: 200 }` (new API for what `set.status` already says); a marker symbol the handler must set (easy to forget, not how Elysia handlers are written).

## ADR-140: Realtime catch-up says when it is not whole (`resync`); slow clients are named in the log and on `/metrics` (2026-12-19)
- Status: accepted. Follow-ups of the WebSocket load round (ADR-138), approved by Akhil on 2026-12-19 under the standing approval of 2026-12-14. Public API additions only (minor): `onResync` on `temenos/client`, the `resync` SSE event and `{ resync: true }` socket frame, and the channel name `resync` reserved. One default changes: Bun's own backpressure limit is 4 MB (Temenos still closes at 1 MB). Amends ADR-124, ADR-136 and ADR-138.
- **Context:** Socket catch-up with `?lastEventId=` shipped with rooms (ADR-136), but two holes were left. (1) A client back after more than the provider keeps (100 messages per channel or room, 5 minutes) got a partial replay, or none, and could not tell: SSE replayed nothing when the id was no longer kept, sockets replayed what was kept, and the docs told apps to refetch "after a long gap" without saying when that was. (2) A socket Bun closed for backpressure looked like a dropped network (1006, no reason, nothing waiting by then), so nothing said a slow client was cut off; only the per-socket path logged it. Also, the catch-up id was applied to rooms joined at any time, so a room joined minutes later replayed messages the client had never been in the room for.
- **Decisions:**
  1. **`missedSince(kept, last)`** decides a replay for one channel or room: the messages after `last` when it is kept (by position, so clocks do not matter); otherwise the kept messages newer than it, and a **gap** unless the kept ones reach back past it, or it is within the 5 minute window (less 5 s for clock skew) and fewer than 100 are kept. An id that is not a UUIDv7, or a history read that fails, is a gap. The window is that of the built-in providers; a provider keeping more only makes a gap appear sooner.
  2. **On a gap an SSE stream sends `event: resync` (no id, so `Last-Event-ID` stays) before the replay; a socket is sent `{ resync: true }` once.** `connectSocket` hands it to `onResync(listener)`, not `onMessage`. `defineChannel('resync')` is refused so an app's channel cannot be mistaken for it.
  3. **A socket's `lastEventId` covers its channels and the rooms it joins while `open()` runs**, then is cleared: a room joined later starts from its next message (the docs already say to join in `open`).
  4. **Temenos checks every open socket once a second** (`getBufferedAmount()`, one native call each) and cuts off one past 1 MB itself, logging `realtime client is not reading; closing its socket` with path, user, tenant, request id, bytes waiting and seconds connected. Bun's `backpressureLimit` moves to 4 MB as the backstop for a client that falls that far behind between two checks; a 1006 close of a socket that was over 256 KB behind at the last check is logged the same way (`closedBy: 'backpressure limit'`). SSE cut-offs log the request id and unread count.
  5. **A socket caught up through Bun's topics moves to them only once the live copies of what it was sent from the history have passed** (those with an id from after its subscription began, at most 1 s), and its own subscription drops them meanwhile. The new `tools/load/ws-replay.ts` found 13 duplicates in 16,500 reconnects across three instances without this (the race ADR-138 fixed for SSE); with it, 0 missing and 0 duplicate.
  6. **Metrics:** `temenos_realtime_slow_clients_total{transport="websocket"|"sse"}` and the gauge `temenos_websockets_open`. The alert `TemenosSlowRealtimeClients` fires when more than 10 a minute are cut off for 10 minutes (a proxy buffering, or messages too large for phones).
- **Rejected:** a replay window sent to the client so it can decide (it moves provider details into every client); clearing `lastEventId` only after the first room join (an app that joins several rooms in `open` would miss the others); turning off Bun's close and dropping messages instead (a client that misses messages silently is worse than one that reconnects and catches up); a per-route label on the slow-client counter (paths with ids would make series without bound; the log has the path).

## ADR-141: Elysia's string-coercing types lose their filler `default`; socket message bodies are checked compiled (2026-12-20)
- Status: accepted. From the performance round on 1.9.0 and Bun 1.5, approved by Akhil on 2026-12-20 ("do it"), with the standing approval of 2026-12-14. No public API change, no behaviour change (patch).
- **Context:** Profiling a plain `GET /books/:id` (`params: t.Object({ id: t.Numeric() })`) in process showed about 40% of the request in Elysia's `applySchemaDefaults`. Elysia runs it whenever a route's schema has a `default` anywhere, and its `t.Numeric()` and `t.Integer()` put `default: 0` on their string member, `t.BooleanString()` `default: false`, and `t.Date()`, `t.ObjectString()`, `t.ArrayString()` and `t.ArrayQuery()` a `default` key holding `undefined` when the app gave none. Those exist only so Elysia's own validation error can show an example value (`expected`), which Temenos never sends. Elysia also turns a `t.Number()` in `params` or `query` into `t.Numeric()` itself, so most routes with a number paid it. Elysia 1.4.34 (the latest 1.4) does the same. The default pass walks every union member of the schema on each request (12 to 20 µs on a route with one number, about 34 µs on a `listQuery` route).
- **Decisions:**
  1. **`dropFillerDefaults()`** (`src/elysia/schema-defaults.ts`) replaces those eight functions on Elysia's exported `t`, once, with ones that remove the filler: the string member's `default` of `Numeric`, `Integer` and `BooleanString`, and any member `default` that is `undefined`. A default the app gives stays on the union (and on the number member), so it still applies. It is replaced on Elysia's own `t`, not only on Temenos's, because Elysia calls `t.Numeric` through that object when it coerces. `schemas/t.ts` and `createApp()` call it (an explicit call, not a side-effect import, since the package is `sideEffects: false`).
  2. **A route whose only defaults were fillers no longer runs Elysia's default pass.** Requests behave as before: a missing optional number stays missing, coercion is unchanged, a given default applies, and errors are the same `400 VALIDATION_FAILED` (a test runs the same requests against both).
  3. **WebSocket `body` schemas are compiled once per route** (`TypeCompiler`), instead of `Value.Check` walking the schema on each message; a schema the compiler refuses is still checked the slow way.
  4. **`tools/load/bench.ts`** measures the framework's own cost per request in process (µs per request per route kind) and serves the same app on a port for wrk.
- **Results** (one 4-core VM, server pinned to one core, logs into a pipe, wrk 2 threads 64 connections, two interleaved runs each; this VM varies by ±30%): `GET /books/:id` 43.5k-44.0k to 52.8k-64.3k rps; a query route with a number 26.9k-31.6k to 45.6k-48.3k; `POST` with an integer field 25.6k to 40.9k-45.5k; `/health` and `listQuery` routes unchanged. In process: 32-36 to 20-25 µs, 38-43 to 22-29 µs, 36-42 to 24-25 µs. The load app over Postgres (`tools/load/app.ts`, resource routes): `GET /books/:id` 9.4k-10.2k to 11.2k-12.5k rps; the list route about 4.4k either way (Drizzle query building and response encoding lead its profile). Socket ping round trips: within noise (about 6.5 µs of server CPU per message).
- **Rejected:** applying real defaults (`listQuery`'s `page`/`limit`) in Temenos instead of Elysia (it would mean reaching into Elysia's per-route validators, or a root transform that drops `default` from the API reference; worth about 3% of a list request next to its database queries); skipping Elysia's per-message `ElysiaWS` wrapper (about a fifth of the JavaScript time of a socket message, but it means replacing Elysia's message dispatch, its parser and response handling included); a shared timer for request timeouts (rejected before, still about 2%).

## ADR-142: A queue that fails a job without running it still runs `onFailure` (`JobRun.gaveUp`); `tmn openapi --check` (2026-12-20)
- Status: accepted. From the Pageloom upgrade to 1.9 (rough edges raised by Akhil on 2026-12-20; standing approval of 2026-12-14). Public API additions only (minor): the optional `JobRun.gaveUp`, and the `--check` flag of `tmn openapi`.
- **Context:** (1) Pageloom moved its render jobs to `onFailure` (ADR-137) and asked whether it runs when BullMQ fails a stalled job. Checked against bullmq 6.7.11 with two worker processes killed mid-job (`attempts: 3`): a stall is not counted as a try (`attemptsMade` stays 0, the job runs again); after the second stall (`maxStalledCount` 1) the stall check stores a deferred failure and the next worker fails the job with `UnrecoverableError: job stalled more than allowable limit` **without calling the processor**, whatever tries are left. So the handler never threw on a last try and `onFailure` never ran: exactly the job that kills its worker (out of memory) lost its last word. (2) Pageloom commits `openapi.json` and had a script to check it was current; `tmn openapi --out` replaced the script but nothing failed CI on a stale file.
- **Decisions:**
  1. **`JobRun.gaveUp?: Error`.** A queue provider that fails a job for good without running it calls the `process` handler with `{ attempt, gaveUp }`. The framework does not run the job's handler; it counts a failed run on `/metrics` (no duration), logs `job failed`, and runs `onFailure` (once, in the job's tenant, as in ADR-137) whatever `attempt` says, since the queue will not try again. It never throws back to the provider.
  2. **`@temenosjs/bullmq`** listens to the worker's `failed` event and, for a job with a `deferredFailure` (the stall limit), calls the handler with `gaveUp` (`attempt` = `attemptsMade`). Its peer range moves to `temenos ^1.10.0`, because an older framework would ignore `gaveUp` and run the handler of a job BullMQ already failed.
  3. **`tmn openapi --check`** writes nothing; it fails (exit 1) with `OPENAPI_MISSING` when the file is absent and `OPENAPI_OUTDATED` when the file differs byte for byte from what the app serves, and lists the operations added (`+`), removed (`-`) and changed (`~`) (`error.details` with `--json`). It compares with the same formatting `tmn openapi` writes, so the file must come from `tmn openapi`.
  4. **Docs:** the jobs guide says what happens when a worker dies mid-job; the upgrade guide gains "From 1.8 to 1.9" for the POST `set.status = 200` change (5f957af), which the 1.9.0 notes did not flag as needing attention.
- **Rejected:** raising BullMQ's `maxStalledCount` so the job keeps its tries (a job that kills its worker would then kill every worker it reaches, and the option is BullMQ's to tune, not the framework's); running the handler once more on a stall-failed job (BullMQ already failed it, and it is the job that crashes workers); a semantic OpenAPI diff that ignores formatting (the committed file is generated, so byte equality is what a client generator sees, and a formatting-only difference still gets a message).
## ADR-143: List routes build their query once per shape; responses with dates are encoded along the paths that hold one (2026-12-20)
- Status: accepted. From the performance round on 1.9.1, asked by Akhil on 2026-12-20 ("do all and merge"), with the standing approval of 2026-12-14. No public API change, no behaviour change (patch).
- **Context:** The load app's list route over Postgres (`resource()` `GET /books`, 20 rows with two dates each) ran at about 4.4k rps on one core. Its profile: about 23% building the SQL with Drizzle (two queries, a count then the page, both built from scratch every request), about 16% TypeBox's `Encode` of the response (Elysia's `t.Date()` is a transform, so the whole page is walked with TypeBox's uncompiled checks at every union, then the result is checked again, running Elysia's `date-time` format regex and a `new Date()` on every date it just wrote).
- **Decisions:**
  1. **`paginate()` on Postgres reuses the built query per shape** (`plugins/drizzle/src/paginate.ts`). A shape is which filters, search, date range, owner and sort a request uses; its values are Drizzle placeholders, filled per request (each through its column's encoder, as `eq(column, value)` does). The query is Drizzle's own unnamed prepare, the same thing running a builder does, so the SQL and the wire protocol are unchanged (no named server-side statements, which poolers in transaction mode refuse). It is cached per Drizzle session (so the primary, a replica and each transaction keep their own) and per table, at most 200 shapes, then it starts over. A `paginate()` with a `where` of the caller's own, MySQL and SQLite keep the builder; `resource()` passes its `{ owner }` rule as a column and a value, so owned lists are cached too.
  2. **The total is counted only when the page cannot tell it.** The page is read first; a page that is not full is the last one, so the total is the rows before it plus its own (an empty page past the end still counts). A short list is one query instead of two.
  3. **Response encoding** (`src/elysia/response-encode.ts`, called by `createApp()`): TypeBox's compiled-check `Encode` gets, once per compiled schema, an encoder that visits only the paths holding a transform and runs it there, choosing a union member with compiled checks, step for step as TypeBox's own walk (the same transform on the same value, the same object copies, the handler's object never changed). The compiled check on the result is unchanged; anything the encoder does not cover (references, recursive types, a transform on an object or array, intersections, records, tuples, `additionalProperties` with a transform) and anything that throws goes through TypeBox's own `Encode`, so an invalid response fails with the same error. A test runs both on the same schemas and values.
  4. **Elysia's `date-time` format answers `toISOString()`'s exact shape first** (`YYYY-MM-DDTHH:mm:ss.sssZ`, month 1-12, day 1-28, hour 0-23): those are always valid dates, which Elysia's check also accepts; anything else still goes to Elysia's check.
- **Results** (one 4-core VM, server pinned to one core, Postgres on two others, logs into a pipe, wrk 1 thread 32 connections, interleaved with `main`; this VM varies by ±30%): `GET /books` 3.6k-4.7k to 5.6k-6.2k rps; `GET /books?filter[author]=&sort=-title` 3.1k-3.7k to 6.0k-6.2k; `GET /books/:id` and a `search` list (bound by Postgres's scan) within noise. In process, encoding a 20-row page with three dates a row: 20 to 10 µs.
- **Rejected:** one query with `count(*) over ()` (Postgres then sorts every matching row instead of keeping the top of the page, and a page past the end has no row to carry the total); Drizzle's named `prepare(name)` (named statements break behind PgBouncer-style poolers in transaction mode); checking the response before encoding instead of after (cheaper, but it answers differently for a date past year 9999 and for strings Elysia's transform can still read); applying `listQuery`'s real `page`/`limit` defaults in Temenos (still about 7% of the route; needs Elysia's per-route validators, as in ADR-141).

## ADR-144: `listQuery`'s defaults are applied by Temenos; reused list rows are mapped once per query; plain unions skip their checks in the response copy (2026-12-21)
- Status: accepted. From the follow-up list-route performance round, asked by Akhil on 2026-12-21 ("do 2 merge then go with 1.10.0"). No public API change, no behaviour change (patch).
- **Context:** After ADR-143, the `resource()` list over Postgres still spent about 6% of its time in Elysia's `applySchemaDefaults` (a generic walk of the whole query schema and value, only to put `page: 1` and `limit: 20` on it), about 6% in Drizzle's `mapResultRow` (which works out, for every column of every row, what kind of field it is), and about 4% in the `exact-mirror` copy Elysia makes after encoding the response (at every union, such as each `t.Date()` and each nullable column, it checks the value against the members one by one, compiled).
- **Decisions:**
  1. **Quiet defaults** (`src/schemas/quiet-default.ts`). `listQuery()` makes the `default` of `page` and `limit` (and of their union members) non-enumerable, in place. The route's own schema still has it; Elysia validates the query with a copy made with spreads (its coercion pass), which leaves it behind, so Elysia sees no default and skips the walk. `validationDefaults()`'s transform hook, which already looks the route's schema up once, fills each quiet default where the field is `undefined`, before validation, so the value is validated and coerced as a sent one would be. The API reference puts the defaults back where they were (`openapi.ts`), so the document is unchanged. Where Elysia does see them (a future version that stops copying), it applies the same value to a field already filled.
  2. **Row mapping for reused queries** (`plugins/drizzle/src/paginate.ts`). A query `paginate()` prepares once gets a `customResultMapper` (Drizzle's own hook, read at `execute()` by every Postgres driver) built from its fields: the same keys in the same order, `null` kept, every other value through the same decoder. Only for flat selects (every field a column or an SQL expression at the top level); anything else keeps Drizzle's mapping.
  3. **The response copy** (`src/elysia/response-encode.ts`). The first time a response check with a transform encodes, its cleaner, when it is `exact-mirror`'s without sanitizers, is rebuilt with `exact-mirror` (Elysia's own copy, found next to `elysia`) from the same schema where every union whose members are all copied as they are (no object, array or reference) is an empty union. `exact-mirror` copies such a union's value unchanged whichever member matches, and also when none does; an empty union does the same without the checks and still marks the field as one whose `undefined` is removed. Unions with an object member, references and anything with `allOf`/`oneOf` are left as they were. A test compares both copies on the same schemas and values.
- **Results** (same VM and setup as ADR-143, interleaved with `main`; Postgres on two cores is now the limit for `GET /books`, so app CPU per request is measured too): `GET /books` app CPU 240-310 to 200-250 µs per request (rps within noise, Postgres-bound); `GET /books?filter[author]=&sort=-title` 4.9k-5.2k to 6.3k-7.3k rps (190-200 to 136-156 µs). In process, a `listQuery` route with no database (`tools/load/bench.ts list`): 64-74 to 32-34 µs.
- **Rejected:** setting Elysia's cached `~hasDefault` on the query validator (it is built inside the route compile, out of reach before it runs); replacing `TypeCompiler.Compile` to drop defaults (global, touches every schema); removing the default from the schema outright (anything else reading the schema, such as TypeBox's `Value.Default`, would lose it); skipping the copy after encoding entirely by building it in the encoder (it would have to match `exact-mirror` everywhere, unions of objects included).
- **Consequence:** a `listQuery()` schema on a route outside `createApp()` (a bare Elysia app) no longer gets `page`/`limit` filled by Elysia; `paginate()` still treats a missing one as 1 and 20.

## ADR-145: `tmn doctor` judges migrations from the catalog for a least-privilege user; `MIGRATION_DATABASE_URL`; codemods that only point (`hints`) (2026-12-21)
- Status: accepted. The last two rough edges of the Pageloom upgrade to 1.9 (pageloom-upgrade notes, 2026-12-20); plan approved by Akhil on 2026-12-21 ("yes go ahead"), standing approval of 2026-12-14. No change to the exports of `temenos`; the CLI gains one environment variable and the `hints` field of `tmn upgrade --json` (minor).
- **Context:** (1) Pageloom's api connects as `pageloom_app`, which does not own the tables (so row-level security applies to it) and has no rights on the `drizzle` schema; its migrations run as the owner from a script. `tmn doctor` as the app could not read `drizzle.__drizzle_migrations`, so since 1.6 its migrations check was `skipped` with a permission hint: the one check that guards a deploy said nothing in exactly the setup a careful production app has. (2) Moving Pageloom from 1.6 to 1.9 needed `currentRequest()`, `onFailure`, `tmn openapi --out` and the POST `200` change found by reading changelogs; the codemods only rewrite code, and none of these is a rewrite.
- **Decisions:**
  1. **`MIGRATION_DATABASE_URL`**, read only by the CLI's database worker (`tmn db migrate`, doctor's migrations check), wins over `DATABASE_URL`; `_FILE` works for both there. The app never reads it, so the owner's password need not be in the app's environment in production; in Kubernetes it goes in the service's Secret and the migration Job uses it, since the Job runs `tmn db migrate`. Not added to the framework's secrets list: `createApp()` does not read it.
  2. **Judged from the catalog.** When reading the migrations table fails with a permission error, on Postgres, doctor reads `pg_class`/`pg_attribute` (readable by every user) and compares with what each migration leaves behind, from its SQL: tables created, columns added, tables and columns dropped or renamed (simulated in order, so a later migration's drop or rename is not expected of an earlier one). The applied count is the last migration whose tables and columns all exist and whose dropped ones do not. A migration with nothing to see (indexes, data, grants) cannot be told; doctor counts it as pending for the risky-statement scan and says it cannot tell. The check says it judged, and names `MIGRATION_DATABASE_URL` for an exact count. Other errors are not judged: they still report. MySQL and SQLite keep the old path (MySQL grants usually cover the whole database; SQLite has no users).
  3. **`tmn db migrate` as a user that may not read the migrations table** stops with `DATABASE_FAILED` naming `MIGRATION_DATABASE_URL`, instead of the bare permission error.
  4. **Codemods may point instead of change:** `hints(file, source)` returns `[{ line, message }]`; a codemod needs `transform`, `hints` or both. `tmn upgrade` and `tmn upgrade --codemods` list the places of pending codemods under "Worth a look" (`hints: [{ file, line, codemod, since, message }]` with `--json`); nothing is written for them, and `--codemods --yes` records them in `temenos.lock.json` like any codemod, so a new app (whose lock lists every codemod) sees none. Files in `codemods/` starting with `_` are shared code, not codemods. Shipped: `current-request` (1.7), `env-boolean-number` (1.7), `job-on-failure` (1.8), `status-wins` (1.9), `openapi-file` (1.10). Each skips test files; run over 50 source files of Pageloom's api they found the six POST routes that set `200` and the stuck-render cron, and one loose match before the job hint was narrowed to handlers written in place.
- **Rejected:** granting `SELECT` on `drizzle.__drizzle_migrations` to the app user from `tmn db migrate` (a grant the owner did not ask for, and the app user then reads a schema it has no business in); comparing migration hashes from the catalog (the hashes live only in that table); a separate `tmn upgrade --hints` command (the hints belong where the upgrade is planned); hints from the installed-version gap instead of the lock (the project's previous version is not recorded anywhere, and the lock already is what "done for this project" means).

## ADR-146: Security review of auth, API keys, tenants and the gateway (2026-12-21)
- Status: accepted. From the security review asked by Akhil on 2026-12-21 ("yes go ahead" to the coordinator's plan, item 3), with the standing approval of 2026-12-14. No public API change (patch). One finding needs a public API decision and is left open (see below).
- **Scope:** `@temenosjs/jwt`, `@temenosjs/better-auth`, `@temenosjs/oauth`, `@temenosjs/api-keys`, the auth chain (ADR-131), service tokens and message signatures (ADR-116, ADR-121), tenant resolution and `requireMembership`, Drizzle row-level security, realtime rooms and channels, CSRF and CORS, idempotency, and `@temenosjs/gateway` with `forwarder()`/`socketForwarder()`.
- **Fixed:**
  1. **API key scopes were lost after one hop.** `apiKeys()` keeps the key on the user under a non-enumerable symbol (`Symbol.for('temenos.apiKey')`), so the `usr` claim of a service token dropped it. The next service saw a user with no key, and `requireScope()` lets such a user through (it limits keys only). A key with `loans:read` could therefore call a `loans:write` route of any service behind a gateway, or one reached with `service()`. The token now has a `key` claim with the key's info (prefix, id, tenant, scopes, data; checked: an object with a string array of scopes, only beside a user), and the callee puts it back on the user where the plugin reads it. The core reads the symbol by its registry name only; it does not import the plugin.
  2. **Open redirect in `@temenosjs/oauth`.** `local()` refused `//host` and `/\host` but not `/<tab>/host`: a browser removes tabs and newlines from a URL (WHATWG URL), so `?redirect=/%09/evil.example` sent the person to another site after a real sign-in. Backslashes, whitespace and control characters are now refused anywhere in the target.
  3. **Gateway credential headers.** `auth: 'verify'` stripped `authorization` and `cookie` but passed `x-api-key` on to every service. It is stripped too (and by `socketForwarder()` without `credentials`). The outgoing request is built from its parts: Bun 1.4.4 keeps the original headers in `new Request(request, { headers })` when the new `Headers` is empty, which a request carrying only a credential header hits.
  4. **Operations routes behind a gateway.** The gateway closes the default first segments (`health`, `ready`, `metrics`, `docs`, `internal`), but a service with `ops: { metrics: { path: '/_m' } }` was reachable through it. A request whose service token is an edge token (`edg`) now gets `404` from health, readiness and metrics, whatever their path. Docs stay readable to the gateway, which merges them (hidden and internal operations are left out there).
  5. **JWT without `sub`.** The default user mapping made `{ id: '' }` from a token with no `sub` (a client-credentials token of the same issuer, for example), a logged-in user. It is now nobody; an app's own `user` option is unchanged. A `secret` under 32 bytes (RFC 7518 §3.2) logs a warning rather than failing, so no running app stops at start.
  6. **API key record without a user id** now logs nobody in.
  7. **Idempotency scope** adds the tenant to the user, route and key.
- **Checked, no change:** HS256/JWKS algorithms are pinned and `exp` required; service tokens are bound to their audience, live 60 s (300 s max accepted) and compared in constant time, with rotation; message user and tenant signatures are bound to the message id and can't be swapped; a credential's tenant beats the resolver (`403 TENANT_MISMATCH`); `requireMembership` answers `404`; Drizzle RLS treats `''` as no tenant and scopes savepoints; realtime rooms are scoped by tenant and a socket subscribes only to topics of its own user and tenant; the CSRF check covers WebSocket upgrades and follows the provider that answers; CORS refuses `'*'` with credentials in production; `/metrics` and the other tokens are compared by hash in constant time; gateway path tricks (`//metrics`, `%6detrics`, case) reach nothing, since the services' router does not decode or merge slashes.
- **Open, needs the owner (decided in ADR-148):** `realtime.publish(channel, data)` with no `to` reaches every stream of the channel in every tenant, even when called inside a tenant's request (rooms are already scoped by tenant; plain publishes are not). Scoping it to the current tenant by default is a behaviour change and needs a way to send to everyone on purpose (a public API addition), so it is proposed, not done.
- **Rejected:** failing at start on a short JWT secret (it would stop running apps on upgrade; the warning names the fix); passing only the scopes (handlers read `currentApiKey().id` and `data` too); marking ops routes by the gateway's knowledge of each service's config (the gateway cannot know it; the service can).

## ADR-147: Socket messages are taken from Bun directly, without Elysia's per-message wrapper (2026-12-21)
- Status: accepted. From the follow-up list of 2026-12-21 (item 2, "Make WebSocket messages faster"), approved by Akhil ("yes go ahead"). No public API change, no behaviour change (patch).
- **Context:** ADR-141 rejected skipping Elysia's per-message path for want of time. Profiling a socket route that answers each message (`tools/load/bench.ts` over a port, new `tools/load/ws-bench.ts`) showed, for every message, a new `ElysiaWS` (its constructor binds fifteen functions: about a fifth of the JavaScript time of a message), an `async` parser, an `async` response handler with an `async` validator per value, and, in Temenos, three more `async` layers around the handler (`message`, `handle`, `runAs`), each a promise even when the handler waits for nothing.
- **Decisions:**
  1. **At `open`, Temenos replaces the socket's `data.message`** (the function Elysia's Bun `websocket.message` calls, already replaced the same way by the gateway's socket pipe) with its own, on routes without their own `parse` or `response` (those stay on Elysia's path, which applies them). It reads the frame exactly as Elysia's parser does (JSON when it starts with `"`, `/`, `[` or `{` and parses; numeric strings by Elysia's own `isNumericString`; `true`, `false`, `null`), hands the handler the wrapper Elysia made at `open` with `ws.body` set to the message, and sends what the handler returns as Elysia does: `undefined` nothing, an object as JSON, anything else as it is; a `Buffer` or an iterator goes through Elysia's own `createHandleWSResponse`.
  2. **The frame is handled in a microtask** after Bun's callback, as Elysia's `await` did: handling it inside the callback made each answer its own system call (measured: kernel time per message doubled).
  3. **`runAs` and `handle` return a promise only when the handler does** (or a test app's transaction has to be attached first). Errors are caught the same way, synchronous or not. `close` keeps a promise (`runAsAsync`).
  4. An error that escapes Temenos's own message code (the handler's errors are already `{ error }` frames) is reported in the app; Elysia's path ran the app's `onError` handlers on it, which only made sense for HTTP.
- **Behaviour kept:** tests send the same frames (JSON, numbers, booleans, null, text, broken JSON) and handlers returning strings, objects, `null`, nothing, a `Buffer` and a generator, and check the frames that come back and their order, and that a slow handler does not hold up the next frame; they pass on `main` and here. The one difference: a handler now gets the same `ws` object for every message of a socket (Elysia made a new one per message, with the same fields).
- **Results** (one 4-core VM, Bun 1.4.4, server pinned to one core, logs into a pipe, 3 interleaved runs; three client processes with 50 sockets and 16 messages in flight each, so the server is the limit): server CPU per message 3.7-4.1 to 2.2-2.9 µs; messages answered per second on one core 274k-324k to 412k-559k. JavaScript time per message (user CPU) about 2.4-3.3 to 1.5-1.9 µs.
- **Rejected:** one shared context per socket instead of one per message (a message's transaction, writes and cancellation are tracked on its context); sending the answer inside Bun's callback (see 2).

## ADR-148: `realtime.publish` stays in the current tenant; `to.allTenants` sends past it on purpose (2026-12-21)
- Status: accepted. The open item of ADR-146. Akhil approved it on 2026-12-21 ("you can do 1 with 1.11.0"): ship it in 1.11.0 with the security fixes. Public API: one addition, `PublishOptions.to.allTenants`, and a behaviour change for multi-tenant apps (minor, not major: no one is known to rely on a cross-tenant broadcast, and the old default leaked one tenant's messages to every other).
- **Context:** `realtime.publish(channel, data)` with no `to` reached every stream and socket of the channel in every tenant, even from inside a tenant's request, job or listener. Rooms were already scoped by tenant; plain publishes and `to: { userId }` were not, so a user in two workspaces got workspace A's message in workspace B, and a forgotten `to.tenantId` showed one tenant's data to all of them.
- **Decision:**
  1. While a tenant is current (`currentTenant()`: a tenant's request or socket handler, a job or listener that runs as one, `withTenant()`, `runWithContext()` with `tenantId`), a publish without `to.tenantId` carries the current tenant as its target, with or without `to.userId`. Only listeners of that tenant get it.
  2. `to.tenantId` still names a tenant outright (another one included): the caller said who it is for.
  3. `to: { allTenants: true }` sends past the current tenant on purpose: every tenant's listeners, or with `userId` that user's in every tenant. It cannot go with `tenantId` (contradiction) or `room` (a room belongs to one tenant): a `TemenosConfigError` says so.
  4. With no current tenant (single-tenant apps, scripts, crons without `withTenant`), nothing changes: no `to` reaches every listener.
  5. A room message carries no tenant target: its provider channel (`<name>@<tenant>/<room>`) already holds the tenant. Providers and the `RealtimeMessage` contract are unchanged.
- **Rejected:** a top-level `broadcast: true` option (the target belongs in `to`, next to `tenantId`); `tenantId: '*'` (a magic string next to real ids); making the change only with a warning first (the old default is the leak, and there are no users to break yet).

## ADR-149: `@temenosjs/server-timing`, a `Server-Timing` header per request phase (2026-12-21)
- Status: accepted. Asked by Akhil on 2026-12-21 ("can we also add elysias server timing plugin as a plugin"), with the standing approval of 2026-12-14. New plugin package; no change to the public API of `temenos`.
- **Context:** Elysia's `@elysiajs/server-timing` (1.4.1) adds a `Server-Timing` header from Elysia's trace API. Tried inside a Temenos app: it works, but (1) its `allow` option never removes the header (`allow: false` deletes it and sets it again on the next line; an async `allow` function races the response and only sometimes wins), (2) it lists every hook of every phase, and a Temenos app registers about 20 of its own, mostly `anon`, so one header is about 1.5 KB of `request.3.onRequest;dur=0.0666050000000098`, and (3) it is enabled in every process where `NODE_ENV` is not `production`, with no way to limit it per request that works.
- **Decisions:**
  1. **Own package on the same trace API, not a dependency on `@elysiajs/server-timing`.** Same option names (`enabled`, `allow`, `trace` with the same phase keys), so its docs carry over. The plugin is `definePlugin({ name: 'server-timing', routes })` whose routes are an Elysia instance with a global `.trace()`; only registered when enabled, so a disabled or production app pays nothing.
  2. **One entry per phase by default** (`request`, `parse`, `transform`, `beforeHandle`, `handle`, `afterHandle`, `error`, `mapResponse`, then `total`), milliseconds rounded to the microsecond; a phase with no hooks for the route is left out (as upstream). `hooks: true` adds `<phase>.<index>.<hook name>` entries before their phase.
  3. **`allow` works:** `true`, `false` (nothing registered), or a synchronous `({ request, path, user }) => boolean` asked when the response is mapped (so the user is known). Anything but `true` (a throw, a promise) means no header; a promise is refused rather than awaited because the response does not wait for it.
  4. **A phase Elysia reports twice** (a validation failure ends `transform` twice) counts once.
  5. **`tmn add server-timing`** writes `.use(serverTiming())` before the modules: a global trace does not reach routes added before it. Category `ServerTiming` in the catalog (not a contract; like `Gateway`), next to Tracing and Errors.
- **Rejected:** wrapping upstream and stripping the header afterwards (no hook runs after the trace's `mapResponse` stop and before the response is built); a `Tracing` provider that also writes the header (one provider per contract would rule out OpenTelemetry alongside it); timing `transaction()` and outgoing `http` calls in the header (useful, a follow-up: it needs a core hook).

## ADR-150: React Email as a plugin: `@temenosjs/react-email` (a preview in `tmn dev`, `tmn mail`) and `renderMail` (2026-12-21)
- Status: accepted. Asked by Akhil on 2026-12-21 ("add react email as plugin"), with the standing approval of 2026-12-14. Adds one export to `temenos` (`renderMail`, with the `RenderedMail` type) and one package; nothing changes behaviour (minor).
- **Context:** React Email already renders mail templates (ADR-049): `mailTemplate({ render })` may return an element, which `mail.send` turns into `html` and `text` with `@react-email/render`, an optional peer. What it lacked: a way to set it up (an app needs the packages and JSX in `tsconfig.json`, which `tmn new` does not turn on), and a way to see a mail while writing it (ADR-049 deferred a preview; the owner did not want a preview route in the app). React Email 6 (checked 2026-12-21: `react-email` 6.11.21) puts the components and `render` in one package, `react-email`, replacing `@react-email/components`; its own preview server expects a component per file with `PreviewProps`, which does not fit `mailTemplate()` objects.
- **Decisions:**
  1. **A development tool, not an app plugin** (ADR-094): `@temenosjs/react-email` is a devDependency named in `tools`; there is no contract to provide, and nothing of it runs in the app. Rendering in the app stays in the core, unchanged.
  2. **`tmn add react-email`** writes the runtime packages to `dependencies` (`react-email ^6.11.0`, `@react-email/render ^2.3.0` (the core's peer, named so it is never left to hoisting), `react ^19.0.0`, `react-dom ^19.0.0`), `@types/react` to `devDependencies`, `"jsx": "react-jsx"` to `tsconfig.json` (a file with comments is left alone, with a note), and the tool. A package the app already lists, in either list, keeps its range. `tmn remove` takes only the tool: templates still need React. `ToolSpec` gains `dependencies`, `devDependencies`, `jsx`, `envLocal` (devtools' `.env.local` check is now its own, not every tool's), `notes` and `guide`.
  3. **`renderMail(template, props)`** in `temenos`: what `mail.send` does before calling the provider (props checked, subject, html, text), now one function that both use, so a preview or a test of a template renders exactly what is sent.
  4. **Templates are found by file name:** exports of `src/**/*.mail.{ts,tsx,js,jsx}` (`files` option to change it) that look like a `mailTemplate()` (frozen, with `name`, `props`, `subject`, `render`). A name used twice is reported and the first is shown.
  5. **Each list or render runs in a fresh `bun` process** in the project folder, with the project's own `temenos` (`Bun.resolveSync`). A saved file is always what is shown (no module cache), and a template that crashes or hangs (20 s) cannot stop `tmn dev`. About 100-200 ms a render, fine for a preview.
  6. **Sample props from the schema:** a property's first `examples` entry, else `default`, else a placeholder of its type and format (Elysia's coercing `anyOf` takes the real type), optional properties included. Editable as JSON on the page, kept in the browser's storage.
  7. **Safety of the preview:** `127.0.0.1` only, `Host` checked (DNS rebinding), a render needs the page's own `Origin` and a JSON body, the page under a nonce CSP. The mail is served from its own path with CSP `sandbox` and no `script-src`, in an `<iframe sandbox>`: its styles and remote images load as in a mail client, scripts never run. No URL token (unlike devtools): the page reads and writes no secret and a stable address can be bookmarked. Not started when `NODE_ENV` is `production`.
  8. **`tmn mail`** lists templates; `tmn mail render <name> [--props <json>] [--text]` prints one, `--json` with subject, html and text.
- **Rejected:** wrapping React Email's own `email dev` (it wants one component per file with `PreviewProps`, a second dev server with its own bundler, and it would not render through `mailTemplate`); a preview route inside the app (owner's answer in ADR-049); `@react-email/components` (replaced in React Email 6); depending on `react-email` from any Temenos package (esbuild, tailwindcss and a CLI for every install); a `preview` field on `mailTemplate()` for sample props (`examples` is standard JSON Schema and also shows in OpenAPI, no new API needed); loading templates in the `tmn` process (stale module cache after a save, and a crash would end `tmn dev`).

## ADR-151: The security headers cover Helmet's defaults (2026-12-21)
- Status: accepted. Asked by Akhil on 2026-12-21 ("what is helmet" → check what temenos sends and add what is missing), with the standing approval of 2026-12-14. No change to the public API: only the default value of `security.headers` grows.
- **Context:** ADR-040 sends `nosniff`, `X-Frame-Options`, `Referrer-Policy`, a strict CSP and HSTS in production. Helmet (the usual security-headers middleware for Node servers, v8) sends six more that apply to an API.
- **Decisions:**
  1. **Built in, not a plugin.** Headers already live in `securityDefaults` with `security.headers` to override or drop each one; a second place to set them would only conflict.
  2. **Added:** `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Origin-Agent-Cluster: ?1`, `X-DNS-Prefetch-Control: off`, `X-Permitted-Cross-Domain-Policies: none`, `X-XSS-Protection: 0`. Values as Helmet's defaults.
  3. **CORP `same-origin` is safe for API calls:** browsers apply it only to `no-cors` loads, so `fetch()` from a `cors` origin is unaffected. It does block `<img src>` from another origin, so **`/_storage` files send `cross-origin`** (private ones are still guarded by their signature). A header on a route's own `Response` wins (Elysia's merge), which is how a user route serving media opts out.
  4. **The API reference keeps every new header;** only the CSP stays off it (ADR-040.4). COOP/CORP do not affect the scripts it loads.
- **Rejected:** `X-Download-Options: noopen` (Internet Explorer 8 only); `Cross-Origin-Embedder-Policy` (Helmet dropped it from its defaults; it breaks pages that embed third-party resources and does nothing for JSON); CORP `same-site` by default (looser than needed when frontends call with `fetch()`).

## ADR-152: Rate limits by API key, tenant or a function; several limits; per-request budgets; sliding windows; login limits; proxy checks (2026-12-21)
- Status: accepted. Asked by Akhil on 2026-12-21 ("yes" to "limits by API key and tenant, a sliding window or token bucket, limits for logins and signups, a warning when no proxy is set"), with the standing approval of 2026-12-14. Widens `RateLimitOptions` and the `rateLimit` options, adds the optional `Cache.count` and `cache.count`, the `TRUST_PROXY` variable and `betterAuth({ rateLimit })`. Existing settings keep their behaviour (minor).
- **Context:** rate limiting (ADR-041, ADR-053) counted one budget by address or by user. A SaaS sells budgets per tenant or per API key ("the Team plan gets 600 requests a minute"), which could not be said. Fixed windows let a client send twice `max` across a window edge. Logins were left to the app (one route budget by address, nothing per account), and Better Auth's own limiter keeps its counts in memory and reads `X-Forwarded-For` whatever `trustProxy` says. Behind a proxy, a missing `trustProxy` silently put every client in one budget.
- **Decisions:**
  1. **`by`** also takes `'apiKey'` (the key `@temenosjs/api-keys` put on the user; prefix and id), `'tenant'` (`currentTenant()`, known by then: the tenant derive runs before the hook) and a function `(req) => name | null`. Every kind counts a request without one by its address, as `'user'` did; a function's `null` leaves the request out of that limit. `req` is `RateLimitRequest`: `request`, `body` (parsed, not validated; there only when the route declares `body`, so no route is made to parse one), `ip`, `user`, `tenant`, `apiKey` (`{ id, prefix, data }`).
  2. **`max`** may be a function of the same `req`, sync or async: a plan's budget. `Infinity` skips the limit for that request, `0` refuses it; anything else that is not a whole number is a `500` (a bug in the app, not the client's).
  3. **A list of limits** at app or route level: all apply. They are checked **in order**, and a request refused by one is not counted by those after it, so a client refused by its own address budget does not use up its tenant's. Costs one cache round trip per limit, in sequence; two limits is the usual case. Headers describe the limit with the fewest requests left; `Retry-After` is the latest among refusals.
  4. **`algorithm: 'sliding'`** (opt in; `'fixed'` stays the default, so nothing changes and the default costs no extra read): the sliding window counter. Windows line up with the clock; the estimate is `previous × (share of the previous window still inside the last per) + current`. `Retry-After` is when that estimate falls under `max`. In the shared cache the previous window is read with a new optional `CacheProvider.count(key)` (Redis `GET`, Memcached `get` of its counter key, memory), and the counter lives two windows. A provider without `count` falls back to fixed windows with one warning, rather than reading a wrong zero. `cache.count(key)` is public, throwing like `increment`.
  5. **Route options carry functions safely:** the macro writes a JSON summary to `detail['x-rate-limit']` (OpenAPI: a function `max` left out, a function `by` shown as `'custom'`) with the checked limits under a non-enumerable symbol, which Elysia keeps (the detail object is merged by reference). A copy that lost it is resolved from the summary.
  6. **`@temenosjs/better-auth`** puts its POST routes that check a password or send a code or mail (`/sign-in/*`, `/sign-up/*`, `/forget-password`, `/request-password-reset`, `/reset-password`, `/send-verification-email`, `/change-password`, `/two-factor/*`, `/email-otp/*`, `/phone-number/*`) on two sliding limits: 10 a minute per address, 5 per 10 minutes per account (`email`, `username` or `phoneNumber`, lower-cased, read from a clone of the request since Better Auth reads the body itself). `rateLimit: { perAddress, perAccount }` changes them, `false` leaves them on the app budget. They are declared through `routes(prefix, { public: true })` ahead of the catch-all, so they use the same macro. Peer `temenos ^1.12.0`.
  7. **Proxy checks:** `trustProxy` defaults to `TRUST_PROXY` (`true`, `false` or a number; anything else fails at startup). In production the first request with `X-Forwarded-For` while it is off logs one warning. `tmn doctor` has a `trust-proxy` check: `ok` when the loaded app trusts a proxy, when deployment files set `TRUST_PROXY`, or when there are none; `warn` when `infra/`, `fly.toml`, `render.yaml`, `railway.*`, `app.yaml` or `.env.production` exist without it (not the `Dockerfile`: `tmn new` writes one for every app). `tmn gen infra --target k8s|helm` sets `TRUST_PROXY=1` on the edge (the app, or the `gateway`), which the ingress controller or Gateway sits in front of.
  8. **Second round, same day (Akhil: "do end to end a final product for rate limiting, I don't want to come back and fix again"):**
     - **`always: true`** on an app limit counts it on routes that have their own `rateLimit` too (with the same counter as elsewhere), so a tenant's quota cannot be escaped by a route with a budget of its own. Refused on a route's own limits. `rateLimit: false` still exempts a route.
     - **A path with no route (`404`)** is counted against the app's limits from the error handler (Elysia runs no transform for it), so probing for paths is limited. Labelled `(no route)` on `/metrics`.
     - **`rateLimitFallback: 'memory' | 'allow' | 'refuse'`** for a failing shared cache. The default becomes `'memory'` (count in this process until the cache answers), stricter than the old "let it through" and still never down with Redis; `'refuse'` answers `503 RATE_LIMIT_UNAVAILABLE`. Logged once a minute at most.
     - **`{ concurrent, by? }`** entries cap requests in flight per name, in this process, as `429 CONCURRENCY_LIMITED` with `Retry-After: 1`. The place is given back in `afterResponse`; that hook is installed only by the routes (through the macro) or the app whose limits have a cap, so other apps keep the hot path as it was. Not shared across instances: a distributed semaphore needs leases and heartbeats in the store, and a per-process cap is what protects a process.
     - **`cost`** (number or function) is how many units a request uses. Added with a new optional `CacheProvider.incrementBy` (memory, Redis `INCRBY` script, Memcached); without it, `increment` is called that many times. A cost of `0` reads without counting.
     - **`/metrics`**: `temenos_rate_limited_total{route,limit}` and `temenos_rate_limit_store_errors_total`.
     - **`@temenosjs/gateway`** takes the full `RateLimitSetting` (peer `^1.12.0`).
     - Out of scope on purpose: floods from many addresses (a CDN, WAF or load balancer stops those before the app), charging units after the handler ran (such as AI tokens; `cost` covers what is known up front, `ai.generate` has `maxTokens`).
- **Rejected:** a token bucket or GCRA (needs an atomic read-modify-write in the store: a Lua script per provider and a new required contract method; the sliding counter needs only an optional read and gives the same protection at the edges); making `'sliding'` the default (one more cache read per request for every app, and a change of behaviour in a minor); counting every limit in parallel (a refused request would still use up the later budgets, tenant included); a route's own limits adding to the app's instead of replacing them (a change of meaning; a list on the route says it); trusting `X-Forwarded-For` automatically when it appears (a client without a proxy would pick its own address); adaptive or cost-based limits (no app asks yet).

## ADR-153: Logging: readable lines in a terminal, levels per part, `setLogLevel`, request line sampling, `onLog` and OpenTelemetry logs; no pino (2026-12-21)
- Status: accepted. Asked by Akhil on 2026-12-21 ("build and make it the best, what about using pino"), with the standing approval of 2026-12-14. Adds options and exports; the only change in behaviour is that lines written to a terminal outside production are readable instead of JSON, and `LOG_LEVEL` is read (minor).
- **Context:** the logger (one JSON line per call, request context, redaction by schema flags and secret values, buffered writes) and the per-request line already existed. Missing: a format for people in a terminal, levels per part of an app, a runtime level change (DESIGN §17 "later"), a way to cut request-line volume on busy services, a way for a plugin to ship logs, and OpenTelemetry log export.
- **Decisions:**
  1. **No pino.** Measured on Bun 1.4.4 writing a request line into a pipe, 300k lines, same fields and one redact path: Temenos 3.2 µs per line, pino 10.4 with its default destination 6.7 µs, with an asynchronous sonic-boom destination 3.7 to 4.1 µs. The Temenos figure includes the context lookup and schema-flag redaction, which pino would need on top through mixins and serializers, and pino's transports run in worker threads. Its field layout (numeric `level`, epoch `time`) would also change every existing line. The record shape stays plain (`level`, `time`, `msg`, fields), so any log tool reads it.
  2. **`format: 'json' | 'pretty'`**, default from `LOG_FORMAT`, else `pretty` when standard output is a terminal and `NODE_ENV` is neither `production` nor `test`, else `json`. Pretty: `HH:MM:SS.mmm LEVEL message key=value...`; request lines read `GET /path 200 3.4ms`, the route only when it differs from the path; error stacks and causes indented below. Same fields as JSON, redacted before formatting. Colour follows `NO_COLOR` / `FORCE_COLOR` / `TERM=dumb`. Own code, no dependency. `tmn dev --all` pipes the services' output, so it sets `LOG_FORMAT=pretty` (and `FORCE_COLOR` when its own stderr has colour) unless the app sets a format.
  3. **`LOG_LEVEL`** is read when `level` is not given (also under `NODE_ENV=test`, so `LOG_LEVEL=debug bun test` shows lines); the Helm and Kubernetes output already suggested it.
  4. **`levels: { name: level }`** matches a line's `job`, `plugin` or `module` binding, narrowest first. Modules do not get a binding automatically: requests have no module in their context, and adding one would cost every request; `logger.child({ module })` is the documented way. Names are looked up in a null-prototype object (and only string values count), so `constructor` is not a level.
  5. **`setLogLevel(app, level, part?)`** changes the live settings (the app's logger reads them on every call) and returns the previous level. No route or signal is opened: which admin can change it is the app's choice.
  6. **`requests: false | { sampleRate, slowMs }`**: failed (status 400 and up) and slow requests are always written; slow ones at `warn` with `slow: true`; `sampleRate` drops a share of the rest at random. `false` also drops the 408 line of a timed-out request.
  7. **`onLog(sink)` in the plugin context**: receives each written record, after levels and redaction; one sink per plugin (a second `setup` replaces it); a throwing sink is ignored. Chosen over a `createApp({ logger: { destinations } })` option because shipping logs needs a connection with a life cycle, which plugins already have.
  8. **`opentelemetry({ logs })`**: `@opentelemetry/sdk-logs` `LoggerProvider` with the tracer's resource, batched OTLP/HTTP (`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, else the base endpoint plus `/v1/logs`), or `SimpleLogRecordProcessor` for an exporter passed in; body = message, severity from the level, the line's `traceId`/`spanId` as its span context, other fields as attributes plus `exception.*` for an error field. Off by default (cost and volume). Ranges `^3.1.2` / `^0.302.0`, the versions older than 14 days (dep-age gate).
- **Rejected:** pino (above); a `fatal`/`trace` level (no use found that `error`/`debug` does not cover, and every level adds checks); sampling by trace decision (a sampled-out trace still deserves its failure lines, which are never sampled anyway); a built-in `/admin/log-level` route (an unauthenticated mistake there is a production incident); auto `module` binding from the route (cost per request).

## ADR-154: Better Auth reads the client address Temenos works out; its counters can live in the app's cache; `queue.add` inside `transaction()` goes through the outbox (2026-12-21)
- Status: accepted. From Pageloom's report on 1.10.0, checked and fixed with the standing approval of 2026-12-14. The Better Auth change and the queue change alter behaviour (a fix and a stronger guarantee); `rateLimitStorage()` is a new export of `@temenosjs/better-auth` (minor for both packages).
- **Context:**
  1. Better Auth (1.7.30) takes the client address from `X-Forwarded-For` as the client sent it (its `advanced.ipAddress` options). Reproduced through `betterAuth(auth)`: a sign-in with a new made-up address each time was never refused; a header holding a list (`a, b`) cannot be trusted without `trustedProxies`, so every such request fell into one shared bucket per path, and three padded requests answered 429 to a real user behind a proxy that appends. The same value is stored as a session's IP. Its counters are in each process's memory, so N instances allow N times the limit.
  2. `queue.add` was never part of the transaction: added inside, the job could run before the commit; added after, a queue that is down (Redis) loses it. The documented way out (emit an event, `queue.add` in its listener) is boilerplate every app writes.
- **Decisions:**
  1. **The plugin rewrites the address headers before Better Auth sees the request**: every header in Better Auth's `ipAddressHeaders` (default `x-forwarded-for`) is removed and the first one is set to `currentRequest().ip`, the address `trustProxy`/`TRUST_PROXY` points at, as Temenos's own rate limits read it. With no address known, the client's headers are only removed. Chosen over setting Better Auth's options: the instance is built by the user and its options are copied at creation, so changing them from the plugin depends on its internals; headers are what Better Auth documents reading. In production, a request whose `X-Forwarded-For` does not contain the address Temenos picked (a proxy that is not trusted) logs one warning naming `TRUST_PROXY`, since every client behind it would otherwise share one sign-in budget.
  2. **`rateLimitStorage()`**, a Better Auth `customStorage` (`consume(key, rule)`, the shape since 1.7.0) on `cache.increment`: a fixed window per key, as Better Auth's own `secondary-storage` mode. A cache that fails, or a call outside an app, counts in the process's memory instead of letting requests through. Opt in, in the user's Better Auth config: the plugin does not change an instance it did not build.
  3. **`queue.add` inside `transaction()`, when the app has an outbox store** (`drizzle(db, { outbox })`), writes a `temenos.job` outbox entry with the data (job name, JSON payload, `at` from `at` or `delay` measured when added, `key`, the request's tenant and user). `transaction()` returns once those jobs are in the queue, so code and tests that read the queue right after it see them as before; event listeners still run in the background. A queue that refuses keeps the entry for the relay, retried like a broker message (never a dead letter, at most 30 s apart). The listener is registered with an app's first job, so any instance's relay hands over an entry another left behind; an instance that does not know the job (a rolling deploy) leaves it for one that does. Rolled back: no job.
  4. **Unchanged without an outbox table or outside a transaction:** the job is added at once and an error reaches the caller (inside a transaction it still rolls the data back, which is the consistent outcome without a durable place to keep the job).
- **Not reproduced (no change):** `tmn openapi --out` on large documents (fixed in ADR-137; a 1.6 MB document passes); two concurrent POSTs with one `Idempotency-Key` on an `idempotent: false` route (concurrent test passes). The doctor reading Drizzle's migrations table as the app role was fixed in 1.11.0 (ADR-145).
- **Rejected:** replacing Better Auth's limiter with Temenos's (its per-path defaults and plugins' rules are useful, and ADR-152 adds Temenos login limits in front of it); a job outbox table of its own (the event outbox already has leases, retries and metrics).

## ADR-155: `queue.add` does not hang while Redis is away; delivered outbox rows are deleted (2026-12-22)
- Status: accepted. From Pageloom's report on 1.12.0, reproduced and fixed with the standing approval of 2026-12-14. New options: `bullmq({ timeout })` and `createApp({ outbox: { keep } })`; new optional `OutboxStore.prune` (minor).
- **Context:**
  1. `@temenosjs/bullmq` used one Redis connection for its workers and for adding jobs. Workers need `maxRetriesPerRequest: null`, which with ioredis's offline queue makes every command wait until Redis is back, so `queue.add` held the request for the whole outage. Since ADR-154 `transaction()` waits for its jobs to be queued, so it held those requests too, although the job was already safe. A command kept that way is also sent when Redis returns; by then the caller has tried again, or the outbox lease (60 s) has run out and the relay has added the job once more.
  2. Delivered rows were never deleted from the outbox (deferred in ADR-046). With jobs going through it, the table grows with every job.
- **Decisions:**
  1. **Jobs are added on a connection of their own** (one more per instance) that never queues commands: `enableOfflineQueue: false`, `maxRetriesPerRequest: 0`, `commandTimeout` and `socketTimeout` of `timeout`. Before each call the plugin waits up to `timeout` (2000 ms) for that connection, so a short outage is waited out; after it the call fails without having sent anything. `cancel`, `schedule`, `depth` and `/ready` use it too. Workers keep the waiting connection.
  2. **A commit waits one second at most for its jobs to reach the queue**, in the core, so it holds for every queue plugin. The hand-over goes on in the background, and the outbox retries it if it fails.
  3. **Delivered rows are deleted after 7 days**, as the inbox's are, from the relay's timer: a minute or two after a start, then about every hour, 1000 rows per statement. `outbox: { keep }` changes the time; `false` keeps every row, for apps that read the table as a log. Waiting rows and dead letters are never deleted.
  4. **No lock across instances.** The deletes are safe side by side (`skip locked` on Postgres; MySQL reads the ids first and deletes by key, so it does not lock the rows it passes). `tryLock` holds a connection while the work needs a second one, which never comes with a pool of one.
  5. **No new index**, so no migration: only one batch an hour reads the whole table.
- **Rejected:** a timer around `queue.add` (the caller gets an error, but ioredis still sends the job later: a duplicate); `bullmq()` failing at once with no wait (a reconnect of a few milliseconds would fail requests); deleting a row as soon as it is delivered (nothing left to look at after an incident); a cron job for the cleanup (it would appear in every app's cron list and in the queue).

## ADR-156: Subscriptions on Stripe and Razorpay (`definePlans`, `subscriptions`), and several Payments providers in one app (2026-12-22)
- Status: accepted. Item 1 of the list Akhil approved on 2026-12-22 ("do all if it makes it easier for user"). Adds exports and an optional part of the `Payments` contract. (155 is the Redis/outbox fix.)
- **Context:** ADR-082 left out subscriptions. Every SaaS app builds them by hand: price ids per environment, a dozen webhook events with different names at each provider, and a rule for who has access. Pageloom also reported that only one Payments provider could be installed, while an app that sells in India and abroad needs Razorpay and Stripe. Checked on 2026-12-22 against Stripe's webhook guide and the types of `stripe` 23.4.0 (API 2026-12-16), and Razorpay's API and webhook docs and the types of `razorpay` 2.9.9. No real account was used.
- **Decisions:**
  1. **Plans live in code.** `definePlans({ key: { name, price: { INR, USD }, every, trialDays } })`. A plugin finds or makes the provider's plan on first use, by a key of plan, currency, amount and period (Stripe: the price's `lookup_key`, one product per plan; Razorpay: a note). Prices and plans cannot be edited at either provider, so a changed amount is a new one and existing subscribers keep theirs. No price ids to copy between test and live.
  2. **One event with the whole state.** `SubscriptionChanged` carries the subscription, not a difference, so one upsert covers every case. On each webhook the plugin asks the provider for the subscription instead of trusting the copy in the event, because neither provider keeps the order. `checkedAt` lets a listener drop an event delivered late (an outbox retry). Cost: one API call per webhook.
  3. **`access`** is worked out for the app: `trialing`, `active` and `past_due` (retries are running) have it; `pending`, `unpaid`, `paused` and `ended` do not. An unknown Stripe status is `pending`, so no access.
  4. **`start()` returns only `url`.** Stripe has no subscription until the customer finishes, so there is no id both providers could give.
  5. **`change()` applies now.** Stripe: `always_invoice` with `error_if_incomplete`, so the difference is paid at once and a declined card changes nothing. Razorpay: `schedule_change_at: now`, with `remaining_count` reset, since it is counted in the plan's periods.
  6. **`cancel()` waits for the period to end** unless `{ now: true }`. Razorpay refuses that before the first charge, so there it cancels at once, and it sends no webhook for a waiting cancellation, so the plugin emits `SubscriptionChanged` with `cancelsAt` itself. `uncancel()` is Stripe only.
  7. **Razorpay needs a number of charges:** ten years of them.
  8. **Only subscriptions with our reference** (metadata or note `temenos_reference`) emit events, so another app on the same account is left alone. A Stripe checkout with `mode=subscription` no longer emits `PaymentSucceeded`/`PaymentFailed`.
  9. **Several Payments providers**, as `Auth` in ADR-131, but never chosen for the caller: each call names one with `provider`, and a call that names none is refused, since a guess would charge in the wrong account. The implementation may give `webhookPath`; two on one path stop the app with the fix in the message. The default path stays `/payments/webhook`, so no dashboard needs changing. A test's override stands for every provider. Payment events gain an optional `provider` (optional because older events may wait in an outbox).
- **Not done:** charging a saved card outside a plan (Razorpay needs a separate mandate flow and approval), changes at the end of the period (Stripe needs subscription schedules), metered prices, coupons, tax settings, a trial-ending event (Razorpay has none; use a cron on `trialEnd`), an event for refunds of a renewal.
- **Rejected:** a separate `Subscriptions` contract (both halves share keys, webhook and provider choice); tables owned by the plugin (ADR-082: the provider is the record, and a table would tie the plugins to a database); choosing the provider by currency (hidden, and an app may sell INR on both); telling providers apart by id (both use `sub_`).

## ADR-157: `@temenosjs/webhooks`, outgoing webhooks to customers' endpoints; `currentEvent()` (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("do all if it makes it easier for user", on the list of SaaS features), with the standing approval of 2026-12-14. New package; one new export in `temenos` (`currentEvent`, with the type `CurrentEvent`). Nothing changes behaviour (minor).
- **Context:** Temenos receives webhooks (`verifyWebhook`) but an app that wants to send them has to build endpoint storage, signing, retries, a log and, most often forgotten, protection against a customer entering an internal address (SSRF).
- **Decisions:**
  1. **`emit` is the only way to send.** `webhooks({ events: [LoanCreated, webhookEvent(FinePaid, { owner, data, name, description })] })` adds a listener per listed event, so a webhook has the guarantees of the outbox and no second call to forget. Only listed events leave the app. The owner is the tenant of the `emit`, or what `owner` answers; an event outside a tenant with no `owner` is logged as an error and sent to nobody.
  2. **The delivery table is the queue and the log.** Instances claim due rows with a lease (every 5 s, and at once after an insert), so it needs no queue plugin, waits of a day survive restarts, and what the customer reads is what the sender works from.
  3. **`currentEvent(): { id } | null`** is the stable id of one `emit`. The delivery's id is a hash of it and the endpoint, inserted with "do nothing on conflict", so a listener that runs twice adds nothing and `webhook-id` is stable. Useful to any listener that must act once.
  4. **Standard Webhooks** headers, `whsec_` secrets and body `{ type, timestamp, data }`, so `verifyWebhook('standard')` and existing libraries accept them. Rotation signs with both secrets for `keepOldFor` (24 h). Secrets are encrypted with `temenos/crypto`; a missing `ENCRYPTION_KEY` stops the app at startup.
  5. **Retries** 5 s, 5 min, 30 min, 2, 5, 10, 14, 20 and 24 h with up to 10 % jitter; a longer `Retry-After` is respected up to 24 h; `410` switches the endpoint off, as does failing for `disableAfter` (5 days), with the event `WebhookEndpointDisabled`.
  6. **Internal addresses:** `https` only, no credentials in the URL, every address the name resolves to must be public (IANA special-purpose lists; NAT64 decoded), and the request connects to the address that was checked, with the name in `Host` and in the TLS handshake (checked on Bun 1.4.5: a certificate for another name is refused). Redirects are not followed, connections are not reused, 1 KB of the answer is kept, and errors never name the address. `allowInternal` defaults to true only when `NODE_ENV` is `development` or `test`, so an unset or unusual value is the safe one.
  7. **`webhookRoutes()` is separate and opt in**, with `role`/`guard`: whoever calls it decides where a tenant's data goes. Another owner's endpoint answers 404.
  8. **Stores:** `WebhookStore` with `memoryWebhookStore` and Drizzle stores for the three dialects at `./drizzle`, `./drizzle/mysql`, `./drizzle/sqlite`; `drizzle-orm` is an optional peer.
- **Rejected:** the app's job queue for retries (the memory queue loses them, some queues cap the delay at minutes, and the log would be a second source of truth); a `webhooks.send()` function (a send outside the outbox); a store on the `Database` contract (it has no query language); a `lookup` option on `node:https` to pin the address (a runtime that ignores it would fail open; a URL with the IP fails closed).

## ADR-158: Audit log: `audit`, `auditTable()`, audited writes and `resource({ audit })` (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("do all if it makes it easier for user", item 3 of the list: who changed what, when and from where, saved in the same transaction), with the standing approval of 2026-12-14. Additive (minor): `audit` and its types in `temenos`; `AuditStore`, `AuditEntry`, `AuditFilter`, `AuditTarget`, `AuditChange` and `DatabaseProvider.audit` in the plugin contracts; `auditStoreContract`; `auditTable`, `insertAudited`, `updateAudited`, `deleteAudited` and `resource({ audit })` in `@temenosjs/drizzle` (Postgres, MySQL, SQLite).
- **Context:** `audited(users)` keeps the last editor on a row, not a history. Apps wrote their own table from `currentRequest()` and `currentUser()`, usually outside the transaction and with secrets in it.
- **Decisions:**
  1. **Same shape as the outbox, files and sagas:** the table comes from the database plugin (`drizzle(db, { audit: auditTable() })`), the API from the core. There is no fallback to memory: an audit log that is lost on restart is worse than an error, so without a table `audit.*` throws and says what to add.
  2. **Writes are recorded explicitly, by three means:** `resource({ audit: true })`, the `*Audited()` functions (one table), `audit.record()` (a business action). The guide says plainly that a plain `db.update()` is not recorded.
  3. **In the change's transaction.** `audit.record()` uses the open transaction, and an entry that cannot be written fails the change. Outside a transaction it writes at once: that is how a refused attempt stays on record.
  4. **Old values are the ones replaced.** `updateAudited`, `deleteAudited` and an audited `resource()` or `updateVersioned(…, { audit: true })` lock the rows (`FOR UPDATE`; SQLite has one writer), then write by primary key, so concurrent edits each record what they really replaced. An update that changes nothing writes no entry.
  5. **Only changed fields**, as `{ field: { from, to } }`; `from` is missing for a new row, `to` for a removed one, whose values are kept whole. The bookkeeping columns (`createdAt`, `updatedAt`, `createdBy`, `updatedBy`, `version`) are left out: the entry says who and when.
  6. **Hidden values are never stored**, only that they changed: the log's own rules (built-in names, `pii`/`secret` schema flags, `logger.redact`, secret environment values), `encrypted()` columns, a resource's `hide`, and `hide`. Personal data in a table that is kept for years and not edited is a problem on an erasure request, so `pii` follows the logs. `encrypted()` is recognised by a registered symbol on its conversion function, because each entry point of the package is bundled on its own.
  7. **Actor:** user id, and the id of the API key they came in with. No foreign key to the user table: the log outlives the user.
  8. **Tenants:** entries carry `currentTenant()`; `list` and `deleteBefore` stay in it, and with no tenant see only entries without one, unless `allTenants: true` (the reasoning of ADR-148).
  9. **Ids are version 7 UUIDs** and pages go by id, so a page is an index range and new entries never shift it.
  10. **One store for the three dialects**, on Drizzle's builders. `changes` and `meta` go to Postgres as `::text::jsonb`, since some drivers encode a `jsonb` parameter twice.
  11. **`tmn eject`** turns an audited resource into `insertAudited`, `updateVersioned`/`updateAudited` and `deleteAudited`, so ejecting never loses the log.
  12. **Retention is the app's:** nothing is deleted by default; `deleteBefore` works in batches of 500. The guide shows how to revoke `update` and `delete` in Postgres.
- **Rejected:** database triggers (they catch every write, but need custom SQL per dialect in the migrations, cannot see the user outside `transaction()`, and would store encrypted or hidden columns as they are); intercepting `db.update()` in `database()` (depends on the query builder's internals, and a hidden read before every write surprises); an entry built from an event listener (delivered after the commit, at least once); a hash chain over entries (every write would wait for the last one; copying to write-once storage proves more); a user agent column (`meta` holds it for the apps that need it); Prisma, Kysely and MongoDB stores in this change (as with sagas, the contract suite is there for them).

## ADR-159: Notifications: `defineNotification()`, `notifications()` and `notify()`; the `Push` contract with Web Push and Firebase (2026-12-22)
- Status: accepted. One of the six SaaS features Akhil approved on 2026-12-22 ("do all if it makes it easier for user"), with the standing approval of 2026-12-14. New exports only (minor for `temenos` and `@temenosjs/drizzle`); two new packages.
- **Context:** telling a person that something happened needs the same code in every product: a table and a bell icon, an email, a text, a push, a page of switches, "do not send it twice", and a background job for each send. `mail`, `sms` and `realtime` existed; push, the stored list, the settings and the call that joins them did not.
- **Decisions:**
  1. **A notification is declared once** (`defineNotification(name, { data, title, body, url, channels, category, required, optIn })`) and listed in `notifications({ types })`. The list is what makes the settings page complete, and an unlisted one is refused by `notify` with the fix. Every channel reuses `title`, `body` and `url`, so the shortest notification is a name, a schema and a title; `email` also takes a `mailTemplate()`, `sms` a template name.
  2. **`notify(to, definition, data, { key })`** takes ids, users or a list. Ids go to `notifications({ users })` in one call: Temenos does not know the app's user table. Everything is validated and rendered before anything is stored, so a template that throws sends nothing.
  3. **One job per message** (`notification-send`, 5 tries), so one bad address is retried alone. Stored rows and jobs share a transaction: the caller's, or one of its own. With an outbox the jobs are written with the data (ADR-154); without one they are queued after the commit.
  4. **`key` is once per person**, kept as a unique `(user, hash)` in the notifications table, for as long as rows are kept. A person whose in-app channel is off gets a hidden row, so the key also holds for email alone.
  5. **Settings are per person, category and channel, and not per tenant**: a cron with no tenant must follow the same opt-out. In-app rows do carry the tenant and are read by the current tenant only, plus rows sent outside any tenant (the rule of ADR-148). `required` cannot be turned off, `optIn` is off until turned on; only choices that were made are stored.
  6. **`Push` contract**: `send(device, message)` returning `{ gone: true }` for a device to forget, optional `accepts(device)` (checked at registration) and `publicKey`. A device is its token's hash: registering it again moves it to the person now signed in, so a shared browser does not show another person's messages. At most 20 per person. One provider per app, as for every contract.
  7. **`@temenosjs/web-push` is our own code** on `node:crypto` (RFC 8291 encryption, checked against the RFC's example, and RFC 8292 keys), about 150 lines and no dependency. The endpoint comes from the client and the server sends a request to it, so only the hosts of the browsers' push services are accepted (`services` adds more) and redirects are not followed.
  8. **`@temenosjs/fcm`** calls the HTTP v1 API with a service account (or Google Cloud's own identity), with no SDK. It uses the message's `token` and `android` fields: Google has newer names for both (`fid`, `android_v2`) and still accepts these; move when it announces an end.
  9. **Tables**: `notificationTables()` returns three tables under fixed names, and `drizzle(db, { notifications: schema })` takes the whole schema, for Postgres, MySQL and SQLite. The store is part of the `Database` contract (`notifications?`), with `notificationStoreContract` for other plugins; Prisma, Kysely and MongoDB have none yet. Without tables everything is in memory, with a warning in production. Rows are deleted after 90 days (`keep`).
  10. **The job dashboard hides what a `notification-send` job says**, as it does for queued mail and SMS (ADR-160): a notification can carry a one-time code.
  11. **In production the app does not start** when a listed notification uses a channel with no provider.
- **Rejected or left out:** three separate options for the three tables (more to get wrong, and none is useful alone); several `Push` providers at once (Firebase also serves browsers, so one covers a site and an app); settings per tenant (above); a `channels` argument on `notify` (the declaration and the person decide); quiet hours, digests and one-click unsubscribe headers (each needs a decision per product, or a change to the `Mail` contract; they can be added without breaking this one).

## ADR-160: A job dashboard: `@temenosjs/jobs-dashboard`, `background`, and queues and outboxes that can be looked into (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("do all if it makes it easier for user", to a list with "a job dashboard: see, retry and cancel jobs, crons and failed messages in the browser"), with the standing approval of 2026-12-14. New public API, optional contract members and a new plugin (minor). (ADR-156 to 159, 161 and 162 are reserved for work running in parallel.)
- **Context:** `/metrics` says how many jobs failed, not which, why, or how to run them again. That took SQL on `pgboss.job`, a Redis client, or SQL on the outbox table. Only broker dead letters had a tool (`tmn dlq`).
- **Decisions:**
  1. **`background` in `temenos`** is the one way to read and change background work: `jobs`, `list`, `get`, `retry`, `remove`, `runCron`, `messages`, `retryMessage`, `discardMessage`. The page is a plugin on top, so an app can build its own. It covers every tenant and checks no access (it cannot know who an operator is); its docs say so, and each change writes a log line with the user.
  2. **Optional contract members**, so third-party plugins keep working: `QueueProvider.inspect` (`JobInspector`: `list`, `depth?`, `get`, `retry`, `remove`) and `OutboxStore.deadLetters` (`list`, `count`, `retry`, `discard`). pg-boss, BullMQ, the memory queue, and the drizzle (three dialects), kysely, prisma and mongodb outboxes have them. SQS and RabbitMQ cannot list, so they show counts and crons. The queue contract test covers `inspect` when it is there.
  3. **Closed by default, everywhere.** `jobsDashboard()` needs exactly one of `allow` and `password` or the app does not start; development is no exception, so nothing changes on the way to production. There is no default role: `admin` often means a customer's admin, and the page shows all tenants. `allow` lets in on `true` only and refuses when it throws. `password` is HTTP Basic, at least 16 characters, compared by digest; it exists because a browser opening a page sends no bearer token. The example password is refused in production.
  4. **Changes only from the page itself:** a custom header (another origin cannot send it without a preflight) and `sec-fetch-site: same-origin` when the browser sends it, besides the app's own CSRF check. The browser repeats a Basic password by itself, so the origin check alone, which looks at cookies, would not do.
  5. **What is shown:** payloads go through the log's redaction, with the names flagged in any event; the body of queued mail and the variables of queued SMS are always hidden; errors go through `scrubSecrets`. `payloads: false` leaves payloads out. The page sets text only (no HTML from data), under a nonce CSP, never cached or framed.
  6. **Broker dead letters: this service's own group only**, for reading and changing. Another service's flagged fields are not known here, so they could not be redacted. `tmn dlq` still covers the system.
  7. **pg-boss** has no call that lists jobs by state, so the inspector reads its `job` table, and counts live there because `getQueue` figures lag by the monitor's interval. A manual retry gives one more try; BullMQ starts the tries again.
  8. **BullMQ crons are now retried and trimmed.** The schedule was made without job options, so a cron that threw was not retried, although the guide said 3 tries, and every finished run stayed in Redis for good. It now carries the cron's retry policy and keeps 20 finished and 1000 failed runs. The next occurrence can be run early but not cancelled: the schedule owns it.
  9. **Memory queue:** the last 100 failed jobs stay in the process so they can be seen and retried.
- **Rejected:** bundling an existing queue UI (one queue library each, a web framework adapter, no crons without a queue, no failed messages, no redaction); putting it in `@temenosjs/devtools` (that is for one developer's machine and refuses to run in production); a default of `role: 'admin'`; opening it without a check in development; editing a payload before a retry (runs unvalidated data).
- **Left for later:** sagas on the page (`tmn sagas` has them), pausing a cron, a `tmn jobs` command.

## ADR-161: Hosted feature flags: `@temenosjs/posthog` and `@temenosjs/launchdarkly` (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("do all if it makes it easier for user", item 6 of the plugin list; "also update the docs and guide users"), with the standing approval of 2026-12-14. Additive: two packages, `envFlags` exported from `temenos`, a third argument to `FlagsProvider.evaluate`, `flagsContract` in `temenos/testing/contracts`. Builds on ADR-083.
- **Context:** flags came from `FLAG_<NAME>` variables only, so a change needed an environment change on every instance, and rules by tenant, plan or experiment were not possible.
- **Decisions:**
  1. **Nothing changes in app code.** `defineFlag`, `flags.enabled` and `flags.value` stay; the plugin provides the `Flags` contract. The official SDKs do the evaluation, streaming and event delivery.
  2. **`evaluate(name, context, fallback)`**: the declared default is passed on. LaunchDarkly wants it for its events and PostHog stores numbers as text or payloads, so a provider must know the type asked for. Existing two-argument providers still fit. With two providers built, `Flags` is no longer experimental (API-REVIEW §8).
  3. **No key means the environment provider**, not an error: a laptop, CI and tests run without an account, with the `FLAG_` variables that already worked. Production logs one warning. `envFlags` is exported for this.
  4. **PostHog, with a secret key:** definitions polled every `refreshSeconds`, flags worked out locally (`onlyEvaluateLocally`). A flag PostHog does not have answers at once: the SDK's own fallback would send one request per call for it, which is every flag that ships before it is created. Only a flag whose definition cannot be resolved locally is asked for remotely.
  5. **PostHog, without one:** one request per person for all flags, kept `refreshSeconds` (at most 5,000 people), concurrent calls share it. The SDK caches nothing, so each `flags.enabled` would otherwise be a billed request in the request path.
  6. **Outage:** the SDK reports a failed request as an empty snapshot, which would read as "no such flag" and silently turn features off; the plugin watches the transport and uses the last known answer, else throws (core then uses the default and warns once). After a failure PostHog is left alone for 10 s, and requests are not retried, so an outage costs one timeout and not one per request. `/ready` does not depend on either service, and the start waits at most `startTimeoutSeconds`.
  7. **Who is asked about:** the user id; the tenant as a PostHog group / LaunchDarkly context of type `tenant` (renamed with `tenantGroup` / `tenantKind`); `attributes` on both the user and the tenant, because the plugin cannot know which one a rule reads. Nothing else of the user is sent (no email, no role). With nobody logged in there is one shared person (`anonymous`, or `tenant:<id>`), so 0% and 100% work in jobs and public routes; a rollout in between is all or nothing for them, and PostHog gets no event about them. LaunchDarkly always gets a user context, since a percentage rollout over a missing context kind falls in the first bucket.
  8. **Names:** PostHog keys get `.` written as `_`. Temenos names cannot contain `_`, so two names never share a key.
- **Verified:** `flagsContract` for both (PostHog in both modes) and `memoryFlags`; behaviour tests against servers on real ports that speak each service's protocol (flag stream and patches, `/flags`, definitions, gzip event delivery), including outage, late start, refused key and shutdown. **Not verified:** a real PostHog or LaunchDarkly account.
- **Rejected:** an option to pass your own SDK client (plugin options are plain data, copied at startup); a health check on `/ready` (a flag outage would take the app out of the load balancer); falling back to `FLAG_` variables for a flag the service does not know (a forgotten variable would override the dashboard); more providers now (Unleash, Flagsmith, GrowthBook: `flagsContract` makes them small when asked for).

## ADR-162: A user dashboard in `@temenosjs/better-auth`, served by the app and built from its `auth.ts` (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 (a self-hosted dashboard for users and their data, based on the app's Better Auth config, with a strong design and a guide), with the standing approval of 2026-12-14. Adds the `dashboard` option of `betterAuth()`, the types `UserDashboardOptions`, `DashboardUser` and `DashboardRequest`, and the command `tmn better-auth admin`. Minor; nothing changes for an app that does not set the option.
- **Context:** every app with sign-in needs a page where staff find a person, change a role, ban, or end a session. Better Auth has the operations but no page, so each app writes one or uses SQL. The first administrator could only be made with SQL.
- **Decisions:**
  1. **Part of the plugin, not a package of its own.** It needs the instance the plugin already holds and is off unless `dashboard` is set. The page is about 600 KB of text in the package (190 KB compressed on the way to the browser) and is read by nobody until someone opens it.
  2. **The config is the source.** Fields, sign-in methods, roles and the tables of Better Auth plugins that point at a user are read from `auth.$context` at run time, so a change in `auth.ts` needs no second change. Fields with `returned: false` and names that look like secrets are left out on the server.
  3. **No frontend build for apps.** The page is React with shadcn/ui components and TanStack Table (owner's choice, 2026-12-22, for the richer table and menus; the first version was Preact without a build). Its source is `tools/user-dashboard`; `bun run build:ui` writes one script and one stylesheet into the plugin, which are committed and imported as text, so they are inlined in `dist`, `tmn build` and `--binary`. A test compares a fingerprint of the source with the built files, and the build writes `THIRD-PARTY-LICENSES.md` from what is in the bundle. The versions are pinned and at least 14 days old, because their code ships in the package. A strict content security policy with a nonce; nothing is loaded from another site, user pictures included.
  4. **Who gets in:** the Better Auth session only (never an API key), read from the database each time instead of the cookie cache; role in `adminRoles` or an id in `adminUserIds`, else `allow({ user, action })`, where only `true` lets in. An impersonated session is refused. With the `admin()` plugin its access control decides each action, on top of `allow`. Without a role field and without `allow`, or with a role a client could set at sign-up (`input` not `false`), the app stops at startup.
  5. **Requests** need the header `x-dashboard` and must be same-origin, whatever the app's CORS rules allow. Changes go through Better Auth's own endpoints with the administrator's session where one exists, so its hooks and checks run; the rest use its internal adapter, so any database adapter works. Each change writes one `user dashboard action` line.
  6. **`tmn better-auth admin <email> [--create] [--name]`** makes the first administrator. A setup page open to the first visitor was rejected: on a public address the first visitor may be anyone.
  7. **`userData`** shows the app's own rows about a user, read only: editing belongs to the app's routes, where its rules live.
  8. **Look:** follows the reference the owner gave: neutral greys, thin lines, a sheet on a grey desk, a dense table, a grouped sidebar with quick actions. Only entries that work for the app's config are shown. The job dashboard has the same look since ADR-163.
  9. **The list on the server, the columns in the browser.** Sorting, filters and pages are queries; order, width and visibility of columns are kept in the browser's storage. **Export** streams the matching users as CSV under the same field rules, needs the permission to view users, guards against formulas in a cell and is logged as `export list`.
- **Limits:** `%` and `_` in a search act as wildcards on adapters that do not escape them. Changes are not in the audit log (ADR-158) yet, only in the app's log.
- **Rejected:** a separate process or container (a second thing to deploy, with its own database access); a hosted service (the ask was self-hosted, and it is people's personal data); on by default (it would add an administrative page to every app that upgrades).

## ADR-163: One look for both dashboards: the job page is rebuilt with the user dashboard's components (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("for jobs have a better ui", after choosing the look of ADR-162), with the standing approval of 2026-12-14. No new public API; the options, addresses and access rules of ADR-160 stay. Not released before, so nothing changes for anyone.
- **Context:** the job page was plain HTML with a hand-written script. It worked, but had no search, no way to change several jobs, no address for one job, and did not look like the user dashboard beside it.
- **Decisions:**
  1. **Shared source, separate packages.** `tools/jobs-dashboard` imports `components`, `lib` and `style.css` from `tools/user-dashboard` and adds only what jobs need. Each plugin still ships its own finished files, so neither depends on the other when installed. `bun run build:ui` builds both, with one build script (`build-page.ts`); the fingerprint of the job page covers the shared files, so a change to a shared component fails the test of both until both are rebuilt.
  2. **The table is one component** (`data-table.jsx`, taken out of the users page): moving, resizing and hiding columns work the same in both.
  3. **The page's files are behind the same check as the rest** (`allow` or `password`), so nothing tells a stranger what runs here. About 180 kB compressed, read when someone opens the page.
  4. **Search runs in the plugin over what the page may show**: at most 1,000 jobs of one state, redacted payloads only (a redacted value cannot be found by guessing it), and none with `payloads: false`. No queue has an index for it, and an optional contract member for one screen is not worth it.
  5. **Totals are what the queue counts, corrected by what was listed**, because counts can lag. Finished jobs have no count, so that list only goes back and forth.
  6. **Schedules are put in words only for the usual forms**; any other shows the expression alone, since a wrong reading is worse than none.
  7. **BullMQ keeps a cron run started by hand** like those of its schedule. It was dropped when it went well, so "Run now" left the last run unknown.
- **Rejected:** copying the components (two looks again within months); a published UI package (an API to keep stable for two internal users); a chart of throughput (added in ADR-164).

## ADR-164: The job dashboard shows the last day: `background.history` and `JobInspector.history` (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("do all", to a list that named a chart of finished and failed jobs), with the standing approval of 2026-12-14. Adds `background.history({ job, hours })`, the optional contract member `JobInspector.history` and the type `JobCounts`. Minor; nothing changes for app code.
- **Context:** the page said how many jobs had failed, not whether it was getting worse. ADR-163 left a chart out because no queue was thought to keep the history; both queues can tell it.
- **Decisions:**
  1. **Half hours of the last 24 hours**, up to the one that runs now. Half hours are whole in almost every time zone, so the server needs no zone, and 48 bars fit a phone. A day is what an operator asks about after an alert; longer trends belong to `/metrics` and Grafana.
  2. **pg-boss: counted from its job table**, through its own index on `(name, completed_on)`, so a read costs what ended in that day and is there right after the upgrade. Its `persistQueueStats` was not used: it writes a row per queue every minute and creates a table a day, which a database user with few rights may not do. The price: a job deleted or run again leaves its old place.
  3. **BullMQ: its own metrics**, on for every worker and kept for 1,440 minutes: two short lists per job name. Finished jobs are not kept there, so there is nothing else to count. It starts with the first worker that has it.
  4. **Memory: counted in the process**, crons included.
  5. **A failure is a job that gave up**, not a try. `null` means the queue does not know, and the page then has no charts.
  6. **Finished above failed on the same hours, each with its own scale:** a handful of failures would not show beside thousands of finished jobs. The page asks once a minute, not every ten seconds.
  7. **The overview is built around what needs fixing** (Akhil the same day: "design a better ui"): failed jobs grouped by job and error, ids and numbers left out of the comparison, each group run again with one button (from the latest 100 failed jobs, and the page says so); then a line per job with its day, how much went well and what it has in the queue. The tiles and the table of counts repeated the sidebar and are gone.
- **Also changed on both dashboards:** messages appear at the bottom right, where they cover no button.
- **Rejected:** a table of our own (a migration for one chart); a choice of period on the page (Redis would have to keep more for everyone).

## ADR-165: The user dashboard's sign-in page covers every sign-in method, and hosts the page for a new password (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("also better auth panels auth pages and add improvements if needed"), with the standing approval of 2026-12-14. No change to the public API; amends ADR-162.
- **Context:** the sign-in page had its own dark blue picture, unlike the pages behind it. It could not sign in with a passkey, sent people elsewhere for a forgotten password, and offered no code by mail as a second step. "Send password reset mail" gave Better Auth no address to return to, so the link in the mail ended on an error page unless the app built its own from the token.
- **Decisions:**
  1. **Same look as the dashboard:** its colours and type, with a drawing of the user list beside the form. The drawing holds no data, because a visitor is not signed in.
  2. **Everything the config has:** password, username, passkey, code or link by mail, social providers with their logos, two-factor by app, mail or backup code, a trusted device, and a new verification mail. Lengths and days are read from the plugins' options. The page calls Better Auth's own endpoints; nothing new checks a password or a code.
  3. **The new-password page is part of the dashboard** (`<prefix>?reset`), and both ways to ask for the mail lead there. It says nothing about users and works for anyone who has a valid token. The page takes the token out of the address as soon as it opens.
  4. **The page Authentication** shows how many people use each method, and the settings for sign-up, passwords and sessions with their names in the code. Visitors who are not signed in get only what the form needs.
  5. **Logos** come from `simple-icons` 16.40.0 (CC0), in one colour. A provider without one there gets its first letter.
  6. **Both dashboards bring their font.** The style named Inter, which most computers do not have, so the text there had other proportions and sat off the middle of buttons. Inter 5.3.1 (OFL, Latin and Latin extended) is now in each plugin as text, about 180 KB, and is served by the app; `font-src 'self'` in the page's policy. Other alphabets use the computer's own font. Line heights and icon sizes are whole pixels, and there are fewer text sizes.
- **Rejected:** a setting for the picture or colours of the sign-in page (nobody asked; `title` is enough); signing up here (the dashboard is for administrators, and `tmn better-auth admin --create` makes them).

## ADR-166: The audit log on Prisma, Kysely and MongoDB; `actorId` in `audit.record()` (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("do it", on a list with "Make the audit log work with Prisma, Kysely and MongoDB"), with the standing approval of 2026-12-14. Additive: an `audit` option on `prisma()`, `kysely()` and `mongodb()`, and `actorId` in `AuditRecordOptions`. Builds on ADR-158, which left these stores out.
- **Decisions:**
  1. **The table is named, not built**, like `outbox` and `files` in these plugins: `{ audit: 'audit_log' }`. Same columns as Drizzle's `auditTable()`, so an app that changes its client keeps its log. MongoDB makes its collection and indexes at start.
  2. **Stores only.** `updateAudited()` and the rest need a table object with columns and keys, which only Drizzle has. Here `audit.record()` with `before` and `after` does it, in the app's own transaction.
  3. **One statement per write on Postgres** (`jsonb_to_recordset` over one parameter), so any number of entries goes in all or none, also outside a transaction. MongoDB opens a transaction of its own for a list outside one.
  4. **JSON in MongoDB too:** `changes` and `meta` hold what the SQL databases hold (dates and ids as text), so an entry reads the same whatever keeps it.
  5. **Values that define `toJSON`** (Prisma's `Decimal`, MongoDB's `ObjectId`, `URL`) are stored as that. Redaction walked their private fields before, so a price became `{ s, e, d }`; log lines had the same fault and are fixed with it.
  6. **`actorId`** says who did it when that is not `currentUser()`: a webhook, a script, a route with a login of its own (ADR-167). The API key is left out then, since it belongs to the logged-in user.
- **Rejected:** a Prisma client extension or a Kysely plugin that records every write (a hidden read before each write, and nothing for raw SQL; the reasoning of ADR-158).

## ADR-167: The user dashboard writes to the audit log (2026-12-22)
- Status: accepted. Asked by Akhil on 2026-12-22 ("do it", on a list with "Record user dashboard changes in the audit log"), with the standing approval of 2026-12-14. No new option. Amends ADR-162, which wrote a log line only.
- **Decisions:**
  1. **On when the app has an audit table.** Whoever keeps an audit log wants the most sensitive page in it; an option could only be forgotten. Without a table nothing changes, and no transaction is opened.
  2. **The change and its entry share a transaction.** Better Auth's adapter runs on the app's `db`, so its writes join. If the entry cannot be written, the change is undone. An instance with its own connection cannot join; there a failed entry is an error after the change, and the guide says so.
  3. **The actor is the person at the dashboard**, found by its own session check, not `currentUser()`, which may come from another login provider.
  4. **No personal data.** The log outlives the user, and deleting a user is often an erasure request. Only yes/no fields, choices, the role and the ban keep their values; every other field is named with `[REDACTED]`. The user's id is the target.
  5. **Signing in as a user is recorded** where Better Auth serves it, since the page calls that endpoint for its cookies. The answer names both people, so a refused attempt writes nothing.
  6. **Downloads and mails are recorded** without a transaction: they change no user, and a mail cannot be taken back.
- **Not covered:** `tmn better-auth admin` (runs outside the app) and the app's own calls to `auth.api`.
- **Rejected:** Better Auth's `databaseHooks` (they see rows, not who acted or why, and are the app's to use); an `audit: false` option (nobody asked).

## ADR-168: The env editor has the look of the dashboards (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("also update the environment view ui"; he chose the env editor in `tmn dev`). No public API change. Amends DEVTOOLS.md §5.2, which wanted a page without a build step.
- **Decisions:**
  1. **Built from `tools/env-editor` with the user dashboard's components** (as ADR-163 did for jobs): React, the shared styles and Inter. One look for every page temenos serves. The finished files are committed in the plugin and a test fails when they are stale. The package grows by about 0.5 MB, in a development dependency only.
  2. **What stops the app comes first.** That is why people open the page.
  3. **The page's own API takes `{ values: { NAME: text | null } }`** instead of one name. Several missing variables are the usual case for a new plugin, and each save restarts the app. All are written or none; a refusal names the problem by variable.
  4. **Removing a value can be undone, removing a secret asks first**, since the page never knows a secret's value.
  5. **The safeguards stay**: token, `Host` and `Origin` checks, secrets never sent. The page's files are behind the token too, and scripts still run only with the nonce.
- **Rejected:** restyling the hand-written page (a second set of components to keep alike); a "reveal" button for stored secrets (they never leave the server).

## ADR-169: More email providers: SendGrid, Amazon SES, Postmark, Mailgun and Brevo (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("add few more mail plugins like twilio sendGrid"); the other four were chosen here, with the standing approval of 2026-12-14. Additive: five packages on the `Mail` contract, which did not change.
- **Context:** only Resend had a plugin. Everything else went through SMTP, which gives poorer errors, needs an open port 587 (blocked on several hosts) and, on AWS, a password in place of the role the app already runs as. The contract table in DESIGN.md has named SES since the start.
- **Decisions:**
  1. **HTTP with `fetch`, no SDK,** for SendGrid, Postmark, Mailgun and Brevo: one request each, as in `@temenosjs/resend`. **SES uses the AWS SDK** (`@aws-sdk/client-sesv2`, a peer like SQS's client), because finding credentials (roles, SSO, web identity) is the hard part and must not be rewritten.
  2. **The options are what sending needs:** `from`, `replyTo`, and what a provider cannot work without (`region`, `messageStream`, `configurationSet`). Tracking, templates and tags stay in the provider's dashboard or wait for a request.
  3. **One error shape:** `status`, `retryable`, and `code` where the provider has one. A lost connection or 30 s without an answer is an error with `retryable: true`, not a job that hangs.
  4. **Idempotency is stated, not hidden.** Only Brevo takes a key (a UUID in the mail's `headers`, remembered 15 or 30 minutes; its documents give both). Its answer `duplicate_parameter` to a mail with a key means that an earlier try was taken, so it counts as sent. For the others the guide says that a retry after a lost answer can deliver twice.
  5. **SES: a sender name outside ASCII is written as RFC 2047 words** by the plugin, since SES refuses it otherwise.
  6. **`tmn new --mail` accepts all of them,** through the same code as `tmn add`.
- **Verified:** `mailContract` for each; requests compared with the providers' current API documents; SES through the real AWS SDK against a server on a real port; generated apps type-check and pass their own test. **Not verified:** a real account at any of the five.
- **Rejected:** one package with a `provider` option (every app would get all options and the AWS SDK); a shared helper package for the few repeated lines (one more package to version); incoming webhooks for bounces and complaints (a feature of its own across all providers).

## ADR-170: PayPal, Paddle, Mollie, Cashfree and Paystack (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("also add more payment plugins"), who left the choice open; standing approval of 2026-12-14. Five new packages; additive in `temenos`: four `verifyWebhook` presets and `customerPhone` in `CheckoutRequest`. Builds on ADR-082 and ADR-156. (169 is the email providers.)
- **Context:** Stripe and Razorpay leave out much of the world and everyone who wants a merchant of record. Checked on 2026-12-23 against the providers' documentation and the code or types of `@paddle/paddle-node-sdk` 3.13.0, `@mollie/api-client` 4.7.0, `@paypal/paypal-server-sdk` 2.5.0 and `cashfree-pg` 6.0.6. No real account was used.
- **Decisions:**
  1. **One per need:** PayPal (its account holders), Paddle (sells for you, with tax), Mollie (Europe), Cashfree (India beside Razorpay), Paystack (Africa). `fetch`, no SDK, as with the first two.
  2. **Subscriptions only where they fit the contract.** Paddle does all of it. PayPal does not: a cancellation is immediate, and a plan change needs the customer's approval on a page, while `change()` answers with the changed subscription. Mollie, Cashfree and Paystack leave parts out and are single payments for now. `subscriptions.*` says so.
  3. **PayPal: the webhook collects.** Approval and collection are two steps at PayPal. Collecting in `get()` or on the return page would lose those who close the tab. Only orders this app made (`reference_id: 'temenos'`) are collected, since another app may share the account and mean to collect later. `PaymentSucceeded` comes from the capture's own event, so a payment that is held for review is told when it clears.
  4. **PayPal's signature is checked here**, not by asking PayPal, because that call needs the exact body inside a JSON document and one more request per event. The certificate's address comes from the request, so it is followed only to `https://api(.sandbox).paypal.com/v1/notifications/certs/`, without redirects.
  5. **Paddle's checkout page is part of the plugin.** Paddle has no hosted page for the web (only for approved mobile apps): a checkout opens on a page of the seller that loads Paddle.js. `GET {prefix}/checkout` is that page, with a policy that allows Paddle only. It takes the return addresses from the transaction, never from its own address, so it cannot be used to redirect elsewhere.
  6. **Paddle prices are made per sale** (non-catalog items), also for plans, so there is no search for an existing price and no race to make one. `taxMode` is `internal` by default: the customer pays the amount the app named, as at the other providers.
  7. **Mollie's calls are not signed.** The plugin takes only the id from them and asks Mollie. A secret in the address stops others from making the app ask, or from having old news told again. What was told is remembered in the cache for three days; a call about an older payment that has a refund is not told as paid.
  8. **Our reference travels as metadata** where the provider's own must be unique (Paystack, Cashfree), so a second try needs no new reference.
  9. **What a provider cannot do is said, not hidden:** no `PaymentFailed` from Paystack; a Cashfree refund made in its dashboard may not name its link.
  10. **Paystack's new signature only** (`Paystack-Signature`, with a time). The old header has none and is deprecated.
- **Rejected:** `verifyWebhook('mollie')` (there is nothing to verify); a shared package for amounts and "tell once" (two small functions; a sixth package to version); Lemon Squeezy and Polar (the same need as Paddle; can follow when asked).

## ADR-180: `tmn add better-auth` works on Prisma and MongoDB too (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("yes", to "Shall I make the command support both?"). No change to the public API. The number leaves room for work in progress.
- **Context:** Better Auth worked on Prisma and MongoDB, but the command wrote Drizzle files only and refused other apps, so people followed a guide by hand.
- **Decisions:**
  1. **The app's database decides**, not a flag: the plugin in `src/app.ts` says which files are written. The catalogue entry lists the other databases under `on`.
  2. **Prisma models are added all together or not at all.** A `User` of the app's own is common, and a half-added set does not compile. The answer then names what to check. `tmn remove` keeps the models, because deleting them drops the tables.
  3. **Prisma runs with `transaction: true`**, so a sign-up saves the user and the password together. **MongoDB goes without `client`**: with it Better Auth opens a session of its own, which cannot join `transaction()`.
  4. The models are the same text as in the guide; a test compares them.
- **Not included:** Kysely (no migration tool to create the tables with), and `tmn new --database prisma|mongodb`.

## ADR-181: Connecting a site: `temenos/frontend`, `tmn client`, and `X-Forwarded-Host` in the CSRF check (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("also make integration with tanstack start, next js, astro any other kits easier"), built with the standing approval of 2026-12-14. Additive.
- **Context:** the docs said "import `type App` and use Eden". In a real site that fails in four ways. The type pulls the API's source into the site's compiler, which does not know Bun, so the build stops. A login cookie of another origin needs CORS, credentials and `SameSite` set right. A page rendered on the server has no cookies unless each call copies them. And Eden's types say `Date` or `string` where the value is the other.
- **Decisions:**
  1. **Types are written out, not imported.** `tmn client` lets the project's own TypeScript print `App['~Routes']` through helper types that live inside a function, where a declaration cannot name them, so the compiler writes the result in full. The file imports nothing, so it also works in another repository. No app code runs. It takes about half a second and works with TypeScript 7, which has no JavaScript API.
  2. **The types say what is on the wire.** An answer's `Date` is a string, `toJSON()` decides, enums and brands are plain; a body takes a `Date` or its string. Elysia's own `422` becomes Temenos's `400 VALIDATION_FAILED`, a handler that returns nothing is `204`. The client turns off Eden's date guessing to match, which also keeps server and browser output equal. Wildcard and WebSocket routes are left out (`connectSocket()` is for the latter).
  3. **The site's own `/api` route is the way in** (`apiProxy()`): a function from `Request` to `Response`, so one implementation serves every kit. Cookies are first-party and there is no CORS. It streams, never follows redirects, refuses `/health`, `/ready` and `/metrics`, and builds the address as text so a path cannot choose the host.
  4. **One client for both sides** (`apiClient()`). On the server it calls the API directly and passes on a short list of the visitor's headers. The list is fixed: forwarding all of them would send `Host`, `Origin` and whatever the kit adds.
  5. **`API_URL` is read by the library**, on each call. Without it, `http://localhost:3000` (or `devUrl`), except in production, where a missing address is an error.
  6. **The CSRF check also accepts the origin named by `X-Forwarded-Host`.** Without it every site would have to be listed. A page of another site cannot send that header: it needs a preflight, which `cors` decides, and an origin `cors` allows was accepted already. Only the first name counts.
  7. **`tmn client <folder>` writes the kit's files once**; they belong to the user and are never replaced without `--force`. Only the types file is regenerated, by `tmn dev`, and checked by `tmn client --check`. The kits are strings in the CLI, not packages: each is two short files.
  8. **It lives in `temenos`,** not in a package of its own: `connectSocket()` is there already, and one version covers both sides.
- **Also fixed:** `SystemApp` lost every typed route of a service with a wildcard route (Better Auth): `Omit` keeps only the `string` key of such a type.
- **Verified** with new apps of Next.js 16.5, TanStack Start 1.170, Astro 7.5, SvelteKit 3.7, Nuxt 4.7, React Router 8.5, SolidStart 2.2 and Vite 8.4, in development and as production builds under Node: sign-up through the site, a page rendered as the visitor and as a guest, a typed call from Chromium, a refused foreign origin, a validation error, an upload, an event stream, a redirect. **Not verified:** a hosted platform (Vercel, Cloudflare, Netlify), an edge runtime, TanStack Start with Solid.
- **Rejected:** a package per kit (eight more to version, for ten lines each); running the API inside the site's server (it needs Bun, and jobs, crons and shutdown need a process of their own); types from the OpenAPI document (needs a running app and loses generics such as streams); templates of whole sites (each kit has its own command, and copies go stale).

## ADR-182: Mongoose and TypeORM (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("add the data plugins also", from a list of five: Mongoose, TypeORM, MikroORM, Sequelize, DynamoDB); standing approval of 2026-12-14. Two new packages; nothing changes in `temenos`' API.
- **Context:** both hand out objects that users keep: a repository or a model made once at the top of a file. `database()` works by swapping the client on each use, which such an object never notices. Passing a `manager` or `session` by hand is what `transaction()` is there to avoid.
- **Decisions:**
  1. **Join where the library itself asks which connection to use.** In TypeORM that is `queryRunner` of the data source's own `EntityManager`: repositories, builders, `BaseEntity` and the manager all read it, so it becomes a getter that answers the open transaction's runner. In Mongoose it is `connection.base.transactionAsyncLocalStorage`, the store behind its own setting of that name; ours answers the open session. Both are changed in place, so there is no wrapper to forget: `typeorm(db)`, `mongoose(db)`.
  2. **Per connection, not per library.** Mongoose keeps that store globally. One global answer would hand a session of one server to a model of another, so the connection gets a `base` of its own that inherits from the real one.
  3. **Not Mongoose's `connection.transaction()`:** it runs the function again after a transient error, and what the function did outside the database would happen twice. So documents are not reset after a rollback either; the page says to load them again.
  4. **The plugin connects.** TypeORM needs `initialize()`, and Mongoose builds collections and indexes in the background. The app starts when they are ready. An index that cannot be made is logged and does not stop the start, since old data must not keep a new version from running.
  5. **A document that does not fit its schema, and an id that is none, are `400`** through `classify`, as a failed check is in SQL.
  6. **TypeORM on Postgres only,** like Prisma and Kysely: the stores are written in Postgres' SQL. Another type is refused, naming the plugin to use instead.
  7. **The shared SQL is a file, copied.** `src/postgres.ts` (errors, timeouts, stores, lock) knows nothing of the ORM, and each ORM plugin is to carry it word for word, checked by a test. A package for it would be one more to version; an export of `temenos` would be public API.
  8. **`tmn db` names TypeORM's commands** and does not wrap them. They work under Bun as they are.
- **Relies on internals:** decision 1 in both. The tests try the ways to read and write that the libraries have, so a release that moves the place fails them; ranges are `^9` and `^1.1`.
- **Verified:** real Postgres 17 and MongoDB 8 (replica set); generated apps with both kinds of entities, and migrations written and run by TypeORM's CLI under Bun. **Not verified:** Atlas, TypeORM's replication setting, Mongoose 8.
- **Rejected:** a wrapper around repositories and models (types and `instanceof` suffer, and one forgotten wrapper writes outside the transaction); Mongoose middleware for the session (it must be registered before each model is made).

## ADR-183: MikroORM, Sequelize and DynamoDB (2026-12-23)
- Status: accepted. The rest of the list of ADR-182 ("add the data plugins also", then "do and merge all once done"). Three new packages; nothing changes in `temenos`' public API.
- **Context:** MikroORM keeps the entities it has loaded, so what must be right is not only the connection but whose entities they are. Sequelize wants `{ transaction }` on every call. DynamoDB has no transaction that stays open: it takes a list of writes at once.
- **Decisions:**
  1. **MikroORM: `orm.em` is the request's.** Its `context` setting is asked on every use; ours answers the open transaction's manager, else one per request or job, made on first use. An app that makes its own `RequestContext` keeps it. `transaction()` is `em.transactional()`, so what is not flushed is flushed at its end.
  2. **A rollback test must not hide a missing `flush()`** nor share entities between requests. So a request there gets a manager of its own on the test's transaction, and the savepoint's own manager is cleared before it ends.
  3. **Two symbols between core and the official plugins,** as `temenos.activeTransaction` is (ADR-079): `temenos.requestScope` answers the object that stands for the request, for 1; `temenos.noRollbackTests` on a provider says why `database: 'rollback'` cannot work, for 6. Neither is public API. The three packages need `temenos ^1.15.0`.
  4. **Sequelize: `query()` and `transaction()` of the instance** hand on the open transaction when none is given. Not its CLS setting: that is one per process, for every instance. Nested transactions use a savepoint of ours, because Sequelize never releases its own and so a failed statement in one goes unseen.
  5. **DynamoDB: `transaction()` collects.** `db.send()` of a write inside it adds to a list, sent as one `TransactWriteItems` when the outermost ends; a nested one that throws cuts the list back. What cannot be true then is refused with a reason: `ReturnValues`, commands of the plain client, PartiQL, more than 100 writes. A commit refused only because an item is in use is sent again, up to five times; nothing had happened.
  6. **No rollback tests on DynamoDB.** Reads would not see the test's own writes. `testApp` says so and what to do.
  7. **A condition's meaning is told by the write it was on:** `attribute_not_exists` on a put is a duplicate, `attribute_exists` in a check is a missing reference. Any other is the app's to name, with the exported `conditionFailed(error)`.
  8. **One table for Temenos on DynamoDB** (`table`), for events, files, the audit log and locks, with two indexes, instead of one option per table: tables there are made by hand in infrastructure code. `temenosTable(name)` describes it.
  9. **Migrations are each library's own:** MikroORM's CLI, and Umzug (Sequelize's) in a script that `tmn add` writes, since `sequelize-cli` writes CommonJS files.
- **Known limits:** the waiting events share one partition of the index, so about 1,000 emitted events a second; the audit log without a tenant or target filter reads that log's index; indexes lag a moment behind.
- **Verified:** Postgres 17 with the suite of ADR-182 and every way to write the two ORMs have; DynamoDB Local; generated apps, with migrations and tables made by the written scripts. **Not verified:** DynamoDB on AWS (throttling, IAM, index lag), DAX, Sequelize's replication, MikroORM on another driver.
- **Rejected:** a snapshot of buffered writes laid over DynamoDB reads (right for a `GetItem`, wrong for a `Query` with filters and indexes, and half right is worse); Sequelize 7 (alpha) and MikroORM 6 (decorators and CommonJS).

## ADR-190: Ranges stop at a tested major, and the newest versions are tried every week (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("yes" to: test MongoDB driver 8, limit the open ranges, test weekly against the newest version of every underlying package). One new `tmn doctor` check, no other API change.
- **Context:** six plugins accepted any future major of the package they build on (`mongodb >=6`, `@prisma/client >=7`, `kysely >=0.28`, `amqplib >=0.10`, `nodemailer >=7`, `mysql2 >=3` and `@libsql/client >=0.10`). MongoDB driver 8.0.0 came out on 2026-12-21 and nothing told us. The weekly canary tried only Elysia.
- **Decision:**
  1. **Every dependency and peer range of a published package has an upper limit**, at a major (or 0.x minor) that passed the type check and the tests. `scripts/upstream.test.ts` fails on an open range.
  2. **`tmn doctor` warns about a version outside a plugin's range** (`plugin-packages`). Bun 1.4.5 and 1.5.0 install it without printing anything (checked with `mongodb` 8 and `kysely` 0.27 from npm), so the range alone would tell a Bun user nothing; npm refuses with `ERESOLVE`.
  3. **`scripts/upstream.ts check <package> [version]`** installs a version in the whole workspace and runs the type check and tests of the packages that use it. A skipped test fails it. The package list is read from the `package.json` files, so a new plugin takes part without setup; packages released together (Prisma, OpenTelemetry, NATS, Drizzle, BullMQ with ioredis) are tried together.
  4. **`upstream.yml` runs it weekly, one job per package**, so the job's name is the culprit. The jobs run very new third-party code, so their token only reads; a separate job writes the issue and takes only known names and version numbers from their results.
  5. **One GitHub issue is the warning:** a failure apps can already install, a failure the range keeps out, or a new major that passes and can be allowed. It is edited while something is open and closed when nothing is. A failed scheduled run alone only mails whoever last touched the schedule.
  6. **A major we know we cannot support is held** (`HELD` in the script, with the reason), and the newest version of the supported major is tried instead.
- **Tested versions:** `mongodb` 6.0.0, 6.22.0, 7.0.0, 8.0.0 (32 tests each; no change needed for 8; 6.0.0 lacks the type of `Db.client`, which only our own source needs). `kysely` 0.28.0, 0.28.21, 0.29.10. `nodemailer` 7.0.0, 8.0.0, 9.0.0, 10.6.6. `mysql2` 3.0.0 (one type in a test differs), 3.27.0. `@libsql/client` 0.10.0, 0.14.0, 0.15.0, 0.17.0, 0.18.0: before 0.18, a transaction on a **local file** can fail to commit with `SQLITE_BUSY` while another query reads; the lower limit stays, as everything else passes. `amqplib` 0.10.0, 0.10.9, 1.0.0, 1.2.0 and 2.0.0 fail, 2.2.0, 2.3.0 and 2.4.4 pass.
- **`amqplib` is now `^2.2`:** the plugin uses its connection recovery (2.x) and `initialMaxRetries` (2.2.0). Older versions were allowed and did not work, so nothing that worked is refused.
- **Prisma 8:** the `prisma` package is at 8.0.1 (`@prisma/client` stays at 7.10.1). It has no `prisma generate`, so `@temenosjs/prisma` cannot work on it. `prisma` is now an optional peer `^7`. Supporting Prisma 8 is a new plugin, not a wider range. (It became the same plugin for both: ADR-192.)
- **New apps keep `mongodb` `^7`:** 8.0.0 is two days old, and Better Auth accepts up to 7.
- **Rejected:** one job with every newest version at once (a red run would not say which package did it); a dependency bot (a pull request a week per package to read, and it tests the range we develop on, not what an app can install); raising lower limits to what we develop on (refuses apps that work).
- **First run (31 packages):** all newest versions passed except `posthog-node` 6.13.4: since 6.12 it reads flag definitions at most every 5 seconds, so `refreshSeconds: 1` with a secret key no longer took effect. Documented; the test waits longer.
- **First run on main (33 packages):** two new versions passed that the ranges refused, and are allowed now: `nodemailer` 11.1.0 (`<12`; it refuses malformed addresses with `EENVELOPE`, which the plugin already treats as final) and 0.303.0 of the OpenTelemetry exporters. The issue names the member of a group that is refused, not only the group.

## ADR-191: Slow and repeated queries, a blocked event loop, the heap, and one computation per missing cache key (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("do what is best and if it solved the problems then do it", about four gaps found by going through a list of common production problems). Additive: `queryStarted()`, `logger.queries`, `logger.blockedMs`, `ops.heap`; `cache.wrap()` behaves better under load.
- **Context:** `/metrics` said that something is slow, never what. A slow request named its route and not its query; an N+1 looked like many fast queries; a handler that computed for a second made every other route look slow. Memory was measured, with nothing to look into it. `cache.wrap()` let every caller compute when a key expired.
- **Decisions:**
  1. **On by default, as log lines.** A warning nobody has to know about is the point. Limits: 500 ms a query, 10 of the same in one request, 200 ms of a blocked loop. An N+1 is logged once a minute per route and query, a block once a minute per set of names; the counters count all.
  2. **One function for database plugins, `queryStarted(statement)`,** returning what to call at the end. It takes the app from the context, so outside a request or job it does nothing, and a client of the user's own can use it. A method of `DatabaseProvider` was rejected: drivers are watched where they are made, not where the provider is.
  3. **Statements without values.** Strings, numbers and placeholders become `?`, which also makes `id = 1` and `id = 2` the same query. MongoDB shows field names only.
  4. **N+1 is per request, not per job:** a job that goes through rows one by one is doing its work. The check runs after the answer.
  5. **Each driver is watched at the narrowest place that sees every query,** in and out of transactions: Drizzle's prepared query class (`queryWithCache`, and `run`/`all`/`get`/`values` for synchronous SQLite), node-postgres clients as the pool hands them out (Kysely, TypeORM, MikroORM, Sequelize), DynamoDB's `send()`, Prisma's driver adapter, MongoDB's `Collection` and cursors. MongoDB's own command events were measured first: with a listener the driver decodes every answer twice, 50% more CPU for 1,000 documents. These are internals; a test per driver counts exact numbers, so an update that moves them fails.
  6. **The event loop is measured with a timer of 50 ms, only while the app listens.** Work that started before the block and ran through it is named, the latest started first, since a handler that computes blocks right after it starts. When the process used less than half of that time as CPU, the line says that it stood still (a CPU limit, a busy machine, a synchronous call) and does not blame the code.
  7. **No worker thread helper.** A `Worker` needs a file of its own, and `tmn build` makes one file, or one executable; a helper would work in development and fail in production, or need changes to the build of every app. A job in another process does the same work and exists. To be looked at again if an answer has to be computed within the request.
  8. **The heap over HTTP, with a token always.** A signal that writes a file was considered; hosted platforms give no shell to send it or to fetch the file. `/heap` counts objects by type (70 ms for a million objects); `/heap/snapshot` is for DevTools and is dear: 5 seconds of standstill and four times the heap's memory for the same million. So the counts come first in the guide, `true` without a token does not start, and gateways and `apiProxy()` do not pass either on.
  9. **`cache.wrap()` shares a computation within the process,** not between instances: a lock in the cache adds a round trip and a way to hang, to save a few computations. Not inside `transaction()`: callers there hold a connection each, and the one they would wait for may need one, which can empty the pool. `delete` and `set` during a computation win, which also closes an old race in which a value read before the delete was stored after it. A computation over 30 seconds, or of a request that was cut off, is not joined.
- **Cost:** 0.2 µs a query and nothing measurable a request (15.7 µs with and without).
- **Rejected:** `explain` of slow queries by the app (runs the query again, on a database already in trouble); serving a stale value while a new one is computed (another option to learn; can be added); a stack trace per query (costs more than all of the above, and drivers have lost the caller by then).
- **Not covered:** a Kysely app that does not pass `{ pool }`, a Prisma client that sent queries before the plugin was made, change streams, cursors after their first batch.

## ADR-194: Public benchmarks against plain Bun and plain Elysia (2026-12-23)
- Status: accepted. Asked by Akhil on 2026-12-23 ("can we add bench marks to temenos"); the owner chose "only plain Bun and Elysia" over adding other frameworks, so the rule in AGENTS.md stays. That choice was changed the same day by ADR-202.
- **Context:** the numbers in `design/BENCHMARKS.md` are per layer, for the people who build Temenos. The FAQ quoted 5 µs per request from there, measured on 2026-12-10 with a silent logger and before the rate limit, the security headers and other defaults existed. Nobody outside could rerun it with one command.
- **Decisions:**
  1. `tools/benchmarks`: the same routes on `Bun.serve`, Elysia and Temenos, with the same Drizzle queries, loaded with `wrk`. `bun run bench` is a quick look; `--write` does five rounds and rewrites `docs/guides/benchmarks.md` from `results/`. A test fails when page and results differ.
  2. Temenos runs with its defaults, log lines into a pipe and the rate limit counting. A second column without the request log shows the cost an app can most easily turn down.
  3. The runner refuses results that would mislead: a variant that answers differently, or a failed request, stops it.
  4. Server processor time per request is reported next to requests per second: it says what a layer costs as an amount, which a ratio of empty handlers does not.
  5. Three suites, after the owner asked to "explain why is the benchmark so" and what it is "in production with all added": `basics` (nothing else on), `parts` (`createApp()` one part at a time, on framework internals) and `production` (login, Redis rate limit, metrics, logs, Postgres, cache). In the last one the plain variants have the same features written by hand and written to be fast, with a token cache like `@temenosjs/jwt`'s: comparing against servers that skip the work would only measure the work.
  6. Not in CI: shared runners are too noisy to compare numbers. CI typechecks the variants.
- **Rejected:** a benchmark per release (the machine changes between runs, so a trend would be noise).
- **Not covered:** a Kysely app that does not pass `{ pool }`, a Prisma 7 client that sent queries before the plugin was made, a Prisma 8 app that does not pass `{ pool }`, change streams, cursors after their first batch.

## ADR-192: Prisma 8, in the same plugin as Prisma 7 (2026-12-23)
- Status: accepted. Recommended by Claude and started on the owner's "do what is best" of 2026-12-23, with the standing approval of 2026-12-14. Additive: `prisma()` takes a second kind of client and a `pool` option, and `@temenosjs/better-auth/prisma` is a new entry point.
- **Context:** Prisma 8.0.1 came out on 2026-12-22 and is what `bun add prisma` installs. It is another ORM under the same name: no `PrismaClient`, no `prisma generate`, a contract (`contract.json`) that the client reads at run time, queries as `db.orm.public.Book.where(...)`, migrations as TypeScript with a graph of contracts. `@prisma/client` stays at 7. Better Auth has no adapter for it (1.7.31).
- **Decisions:**
  1. **One plugin for both.** What the plugin does (transactions, outbox, files, audit log, lock, errors) is SQL that only needs "begin" and "run this text"; those two differ, and nothing else. The version is read from the client (`$transaction` exists on 7 only). Apps on 7 change nothing.
  2. **Savepoints are ours on both.** Prisma 8 has nested transactions with a handle of their own, which refuses statements still on their way when it ends; a rollback test with an event listener does exactly that.
  3. **Raw SQL answers one `jsonb` column.** Prisma 8 wants a codec for every column. `select to_jsonb(q)` holds any row, so the stores stay the same text as for the other databases.
  4. **`prisma(db, { pool })`** for `/metrics`, as in the Kysely plugin: the client does not show the pool it was given. The slow and repeated query log (ADR-191) reads the same pool.
  5. **An adapter for Better Auth of our own**, in `@temenosjs/better-auth/prisma`, because the login is what most apps need first. It opens its transactions through `transaction()` when it runs in an app, so events and audit entries from Better Auth's hooks follow the commit. A row is claimed or counted with every condition checked again in the statement that writes, not only its id: `updateFirst()` and `deleteFirst()` of Prisma 8 find first and then write by id, which lets two requests through (7 of 20 where 4 were allowed). It also answers Better Auth's `generate` command with models for Prisma 8. To be dropped when Better Auth has one.
  6. **`tmn add prisma` writes Prisma 8**, the version its users get and read about; starting on 7 now means rewriting every query later. `tmn db` and `tmn add better-auth` look at `prisma.config.ts` and do what fits the version.
  7. **`tmn db generate` plans from the newest migration on disk**, not from the database last migrated from this folder (Prisma's default), so two migrations can be written before one has run, and a colleague's checkout works. Two branches that each added one are left to Prisma's own message. A change that loses data is a question to a person (`NEEDS_ANSWER` without a terminal), never answered by `tmn`.
  8. **The contract is committed**, as Prisma asks. The one of the empty schema comes with the template, so a new app type-checks at once; a test compares it with what Prisma writes.
- **Verified** on Postgres 17 with Prisma 8.0.1 and 7.10.1 under Bun 1.4.5: the suite of the ORM plugins on both; the tables of the docs made by Prisma itself; apps grown with `tmn add prisma` and `tmn add better-auth` on both, from an empty folder to a passing test. Better Auth's own adapter tests (`@better-auth/test-utils` 1.7.30, in vitest, once by hand): 468 of 468 (normal, sign-in flows, case, transactions, joins, number ids, UUIDs). **Not verified:** Prisma's other databases, extensions, Prisma Postgres, moving a real app from 7 to 8.
- **Risk:** 8.0.1 is a day old. The weekly run tries `prisma` (8) and `@prisma/client` (7) as two jobs.
- **Rejected:** a second package (the same stores and tests twice, and "which one do I need" for every user); converting apps from 7 to 8 (their queries are theirs); keeping new apps on 7 until 8 has settled (considered as with `mongodb` 8, but there the code stays the same).

## ADR-193: The framework is called Temenos JS (2026-12-23)
- Status: accepted. The owner asked for the change and approved this scope on 2026-12-23.
- **Context:** "Temenos" is also the name of a banking software company that has developers among its users, so the name alone is hard to search for. The GitHub organisation, the npm scope and the docs address already say `temenosjs`.
- **Decisions:**
  1. **"Temenos JS" wherever people read the name:** the docs site and its wordmark, READMEs, TSDoc, `llms.txt`, the AI kit, `tmn`'s messages, the Grafana dashboard's title. A test in `docs/scripts/commands.test.ts` keeps guides, READMEs and the AI kit that way.
  2. **Names in code do not change:** the packages `temenos` and `@temenosjs/*`, the commands `temenos` and `tmn`, `temenos.config.ts`, `TemenosConfigError`, alert names, metric names, the `Temenos-*` message headers and the webhook user agent. No app has to change anything.
  3. **The mark stays;** the wordmark beside it gets "JS" in the accent of the mark's last leg.
  4. Earlier entries here and in the changelogs keep the old name; they are history.
- **Not settled:** whether "JS" is enough apart from the company's trademark. That needs a trademark check, not a design decision.

## ADR-195: Four hardenings from the security review of 2026-12-23 (2026-12-23)
- Status: accepted. The owner asked for the review ("lets use fable to see if there are any vulnerabilities in temenos when building production grade applications") and chose "Fix all four, then release" on the card of 2026-12-23. Additive API: `apiProxy({ trustProxy })`, `apiClient({ trustProxy })`, a second argument of the proxy route (`ApiProxyRequest`).
- **Context:** the review read main at 709dd55, with everything since 1.14.0. Login, CSRF, tenants in Drizzle, payment webhooks, outgoing webhooks, push endpoints, storage, the dashboards and the generated infrastructure held. Four places did not say what the code around them assumed.
- **Decisions:**
  1. **The site says where a request came from, never the visitor (ADR-181 amended).** `apiProxy()` copied `X-Forwarded-For` as it arrived, and the guide sets `TRUST_PROXY=1` on the API, which believes the last entry. In front of a site reached directly that entry is the visitor's own text. Now `X-Forwarded-For`, `X-Real-IP` and `Forwarded` are dropped, and one address is sent: the kit's (`proxy(request, { address })`), else the entry that `trustProxy` proxies in front of the site wrote (the option, or `TRUST_PROXY` on the site's server, read the same way as on the API). `apiClient()` on the server does the same with the page's headers. With neither, the API sees the site's server for everyone: one shared limit is the safe failure, and the guide says how to leave it.
  2. **The generated route files stay as they are.** Passing `getClientAddress()` and its like from each kit needs each kit installed to check, and most deployments have a proxy in front, where `TRUST_PROXY` is the answer. The guide shows the second argument.
  3. **IPv6 is counted by `/64`** in the rate limit. A `/64` is the smallest block a network is given, so it is the nearest thing to "one client" that IPv4 has in an address. Only the counting name changes; logs, `currentRequest().ip` and `RateLimitRequest.ip` keep the address.
  4. **A GitHub or Razorpay delivery is remembered by its signature** (ADR-043 amended). Their delivery id headers are outside the signature, so a captured delivery sent again under a new id passed the repeat check. Two genuine deliveries with byte-equal bodies inside 24 hours are now one; their bodies carry ids and times, and a refused one is retried by the provider after the window or by hand.
  5. **`HEAP_TOKEN` is 32 characters or more** (was 8; ADR-191 amended): the operations routes are outside the rate limit, so the token's length is the only limit on guessing, and the prize is every secret in memory. Not yet released, so nobody's app stops starting.
- **Rejected:** checking the age of PayPal's signed transmission time (whether a retry carries the first time or a new one could not be read from PayPal's documentation from here; a wrong guess refuses genuine retries); a limit on failed tokens for the operations routes (a long token makes it pointless, and a probe must never be locked out by someone else's guesses).
- **Not covered by the review:** `tmn mcp`, the mail preview tool, the search plugins, the stores of the newest database plugins.

## ADR-196: Second round of the security review: saga step ids, PayPal age, search and audit filters, the kit's address (2026-12-23)
- Status: accepted. The owner said "yes" on 2026-12-23 to the three items left by ADR-195, and "yes" to publishing the saga fix as 1.15.1 once its checks pass.
- **Context:** this round read `tmn mcp`, the mail preview tool, the search and AI plugins, the stores of the newest database plugins and sagas. `tmn mcp`, the mail preview, the AI plugins and the SQL and DynamoDB stores held.
- **Decisions:**
  1. **Only the system's own calls keep a request id that names a saga step (ADR-114, ADR-135 amended).** A step's work runs under `saga:<id>:<step>`, and an event emitted under that id is the step's answer. `x-request-id` was taken from any caller, so an event emitted while handling a request from outside could be taken as the answer of a step the caller named. Now such an id is kept only on a request with a service token (which `resolveUser` checks before any handler runs); otherwise a new id is made. A gateway's token (`edg`) vouches for the user, not for the id, so that combination is `401`. `forwarder()` and `socketForwarder()` send on the id the app gave the request. A test keeps the attack.
  2. **PayPal: four days.** PayPal's documentation says a failed delivery is retried up to 25 times over 3 days; it does not say whether a retry carries the first try's time. Four days covers both readings. The delivery is remembered for the same time, so one that is forgotten is also too old. A resend by hand after that may be refused; `tolerance` is the way out, and the guide says so.
  3. **`search.remove()` drops ids that `upsert` would refuse,** since they cannot be in the index and the Typesense plugin wrote them into a filter. The plugin quotes ids as it quotes filter values. **`search.query()` checks filter values when it runs** (text, finite numbers, booleans, lists of those, ranges of numbers): a value of another shape was written into the engine's filter as it was.
  4. **`audit.list()` takes text only** for `actorId`, `action`, `requestId`, `cursor` and `target.type`: the MongoDB stores compare them as given, and an object there is a query. The tenant was never the caller's to change.
  5. **The kit's address is written by `tmn client`** for SvelteKit, Astro, Nuxt, SolidStart and TanStack Start, checked against the installed types of each (`getClientAddress`, `clientAddress`, `getRequestIP`). `address` may be a function, and one that throws counts as unknown (Astro and SvelteKit throw where they cannot tell). **The trusted proxy's header now comes first** (ADR-195 amended, where the kit's address won): behind a proxy the connection the kit sees is the proxy's, so the kit's address would have put every visitor in one bucket. Next.js and React Router give a route no address.
- **A patch release:** every item closes a way in or fixes 1.15.0's order of the two addresses; the function form of `address` is the one addition.
- **Not done:** an advisory for item 1 (the owner publishes advisories; a draft goes to the project files).


## ADR-197: Attack test against OWASP: what broke and how it was closed (2026-12-23)
- Status: accepted. The owner asked on 2026-12-23 for "a full test on every possible scenarios available for attacks", "take owasp as base", then "do and merge it".
- **Context:** a threat model of every entry point and kind of attacker, then attacks on running test apps: core HTTP, the auth plugins, tenants and data, microservices, realtime and the frontend proxy, outgoing calls and webhooks, `tmn` and the generated Docker, Compose, Kubernetes and Helm files. Mapped to the OWASP Top 10:2025, the API Security Top 10 2023, ASVS 5.0, the Web Security Testing Guide 4.2 and the LLM Top 10. The auth plugins, CSRF, outgoing-call address checks, webhook signatures, realtime isolation, row-level security with a plain role, field encryption, storage keys and the rate limit held. What follows broke.
- **Decisions:**
  1. **A request's path is found the same way whatever the `Host`.** Elysia looks for the path from the eleventh character of the URL by default, so with a `Host` of one to three characters the first part of the path was skipped, and `/public/admin/x` was answered by the route `/admin/x` while a proxy or a gateway had judged `/public/...`. `createApp` sets `handler.standardHostname: false`, which starts after the scheme.
  2. **Every handler's promise is awaited.** Elysia decides from a handler's source text whether to await it; `() => cond ? work() : other()` and similar shapes were not awaited, so a rejection skipped the error handler and the answer was a bare `500` without the standard body or headers (and without a log line). `elysia/await-handlers.ts` wraps a non-async handler whose text Elysia would not await; an async one is untouched. `serve.error` is the last resort and answers in the standard shape.
  3. **Query values stay out of logs, error trackers and spans.** A failed query's message carries its parameters (`params: ...`, `invalid input syntax for ...: "value"`), and drivers hang `params`, `parameters`, `bindings` and `values` on the error. All are redacted before the error goes anywhere.
  4. **The gateway closes `health`, `ready`, `metrics`, `heap` and `internal` behind doubled slashes and encoded names too** (`/catalog//internal/...`, `/catalog/%69nternal/...`).
  5. **A message that names a user must be signed (ADR-118 amended).** With `SERVICE_SECRET` set, a message with an `actor` but without a `temenos-user` header that checks goes to the dead-letter queue; before, the listener ran as that user id. Replay of a read model applies the same check and runs each message in its tenant.
  6. **The site's `/api` route writes `X-Forwarded-Host` and `X-Forwarded-Proto` itself** and takes a visitor's own only from a trusted proxy (`TRUST_PROXY` on the site); it never passes on `x-service-token`. Before, a visitor could name the host the API compares `Origin` with.
  7. **Calls between services do not follow redirects.** A service that answers `3xx` no longer sends the service token to the address it names.
  8. **Drizzle tenants.** A tenant whose schema does not exist is an error (before, `search_path` fell through to `public`); a schema name over 63 bytes is refused; `resource()` runs a tenant's request in `transaction()` and never takes a `tenantId()` column from the client; with `tenant: { rls: true }` the app says at start, at error level, when its role skips row-level security. It does not refuse to start: the database may not answer yet, and tests run as the owner.
  9. **`audit.record({ hide })` covers `meta` and nested values.**
  10. **Idempotency keys are kept per path as asked,** not per route pattern, so one key on `/loans/1/return` cannot replay the answer of `/loans/2/return`.
  11. **`tmn gen infra`: the service image never takes `infra/*/secrets`** (the Helm and Kubernetes `.env` files were copied into every service image of a system); a variable known only from `.env.example` whose name looks like a credential goes in the Secret, not the ConfigMap; the development Compose file binds Postgres and NATS to `127.0.0.1`.
  12. **`tmn`:** skill names in `temenos-lock.json` are plain names (`tmn remove` deleted the folder a name pointed at); the worker's answer file is private and never follows a link; `tmn dlq` and `tmn sagas` print stored text without terminal control characters; `tmn gen error --message` escapes quotes; a service path in `temenos.system.ts` is a plain path; a `tmn mcp` tool refuses a value that starts with a dash, which the command read as a flag (`--cwd` ran `run_tests` in another folder).
- **What a user must do:** anyone who built service images from a system that had `infra/helm/secrets/*.env` or `infra/k8s/secrets/*.env` filled in should run `tmn gen infra` again, rebuild, delete the old images and rotate those secrets.
- **Left as it is, on purpose:** the size limit of a body without `Content-Length` (documented); a request id from the client; webhook replay memory per instance while the cache is down; one `SERVICE_SECRET` for a system.
- **A patch release** for `temenos`, `@temenosjs/gateway` and `@temenosjs/drizzle`: no public API changes (the API reports are unchanged).

## ADR-198: After the attack test: skills from other packages ask first, and smaller hardening (2026-12-23)
- Status: accepted. The owner asked on 2026-12-23 to "fix if still issues are present" after the attack test (ADR-197).
- **Decisions:**
  1. **`tmn ai update` installs a skill from a package outside `@temenosjs/` the first time only with a yes** (the question in a terminal, `--yes` elsewhere); until then the skill is in `skipped` with the reason (DESIGN §22 amended, where every `temenos-plugin` package's skills were installed without a word). A skill is text the project's AI agent follows, so a new dependency could give the agent instructions nobody read. An update of a skill already installed was shown and asked before, and still is.
  2. **The two workflows that hold `NPM_TOKEN` run actions by commit id,** and the one that only moves a tag checks out without keeping credentials. A publish job behind a protected environment needs a repository setting and stays the owner's.
  3. **`tmn new system` writes `.env` readable by its owner only.**
  4. **The generated Compose file drops every Linux capability from the services and sets `no-new-privileges`,** as the Kubernetes output does.
  5. **Guides:** the cache adds no tenant to a key; `callerService()` is a name, not an identity, while a system shares one secret.
- **Not done, with the recommendation:** `BETTER_AUTH_URL` keeps its localhost default in a new app (making it required breaks the generated tests and every guide that starts an app without it; a `tmn doctor` warning in production is the better step). `.npmrc` stays out of the generated `.dockerignore` (a private registry needs it at build time; a build secret is the answer, which is a Dockerfile change to try on a real build). One database role per service in the generated Compose file, and a password for its Redis (neither is published outside the Compose network). A `guard` option for `resource()` (an API change).

## ADR-199: SQL written in one pass, Redis commands sent together, and a lighter request (2026-12-23)
- Status: accepted. The owner asked for work on inserts and Redis-cached reads, the two weak spots of the public benchmarks (ADR-194), and then for a performance audit end to end, on 2026-12-23. No public API change, no behaviour change (patch). No default is turned off.
- **Context:** profiles of the production benchmark app. Building an insert with Drizzle was about a third of the whole request. Every Redis command was a system call of its own, although Bun writes commands together: it does so for commands of one task, and each request is a task. A transaction made two contexts that inherit from the request's (`Object.create`), and an object used as a prototype gets a hidden class of its own, which is slow to make and makes every later read of a context slow.
- **Decisions:**
  1. **`@temenosjs/drizzle` replaces `SQL.prototype.buildQueryFromSourceParams`** (`src/sql-text.ts`) with one that walks the same pieces in the same order and appends to one text and one list, instead of a `{ sql, params }` per piece merged at every level. All dialects, all drivers. What a class is (a column, a table, a parameter) is worked out once per class. Drizzle's peer range is `^0.45`, and a test runs both on the same queries. Building an insert goes from 33 to 9 µs, a select by id from 31 to 13, an update from 35 to 10 (in isolation).
  2. **`@temenosjs/redis` sends the commands of one turn of the event loop together** (`src/commands.ts`): they wait for `setImmediate`, in order. Scripts go by their hash (`EVALSHA`), with the text when the server answers `NOSCRIPT` and always for a user or proxy without `EVALSHA`. One timer watches all commands, since they all have the same time to answer.
  3. **Contexts are classes.** `withContextOverride()` makes an object with getters that read the outer context, live as before. What the framework notes about a request (wrote, cancelled, its queries, its deadline) is on its context instead of in a `WeakMap` each. An outermost `transaction()` makes one context instead of two; its own work goes from 6.6 to 3.8 µs.
  4. **One timer for the default deadline** of 30 seconds, which nearly every request has: they run out in the order they came. A route's own `timeout` and a caller's budget keep a timer of their own.
  5. **The log line and `/metrics`** remember which field names are hidden and the label keys of each route's answers.
  6. **`@temenosjs/jwt`** walked all 10,000 remembered tokens for each new one once the list was full. The oldest are first, so it stops at the first that is still good.
- **Results** (one 4-core VM, server on one core, 64 connections, nine interleaved runs of 1.15.1 and this): processor time per request, an insert in a transaction 312 to 245 µs, a row cached in Redis 73 to 59, one row from Postgres 132 to 112, 20 rows 159 to 136, a small answer behind a login 53 to 44. With 256 connections a cached row goes from about 12k to 21k requests per second and its median from 19 to 10 ms; with one connection it is no slower.
- **Rejected:** a cache of whole insert statements per table and columns (what is left of building one is small now, and every default, casing and driver would have to be part of the key); one `WeakMap` for everything noted by `Request` (an app mounted in another would write over the outer one's); a memory copy in front of Redis (another instance's delete would not be seen).

## ADR-200: An installed `tmn` runs the app's own copy (2026-12-23)
- Status: accepted. The owner answered "do and merge it" on 2026-12-23 to the question whether `tmn` should switch to each app's version by itself.
- **Context:** the docs now start with `bun add -g temenos`. A global `tmn` ran its own version in every app, so it could write code for a newer or older `temenos` than the app uses, and `tmn doctor` judged the app by the wrong release.
- **Decisions:**
  1. **`tmn` looks for `node_modules/temenos` from the folder it runs in (or `--cwd`) upwards** and, when that is another copy than itself, runs that copy's command file. The version is not compared: the same copy that `bunx temenos` runs is always the right one.
  2. **In the same process, by importing it.** Terminal, stdin (`tmn mcp`), signals and the exit code need no forwarding.
  3. **`tmn new` is not handed over:** a new app should be of the newest version installed, also when the command is typed inside another project.
  4. **Copies from before this release are handed to as well;** they need to know nothing about it. A global `tmn` of 1.15 or older keeps its own version until it is updated once.
- **Trust:** this runs code from the project's `node_modules`, as `bunx temenos` and every command that loads the app already do.
- **Rejected:** a warning when the versions differ (one more thing to fix by hand); a child process (signals and prompts to forward); a switch to turn it off (nobody needs it yet; the file can be run by its path).
## ADR-201: Second security audit: what was closed and the choices made (2026-12-23)
- Status: accepted under the owner's standing word ("do what is best for temenos", "do a rigorous security audit ... and fix if still issues are present"). The new options below are additions to the public API and are the owner's to confirm before a release.
- **Context:** after ADR-197 to ADR-200 a second audit ran nine testers over routing, auth, tenants and data, services and jobs, realtime and outgoing calls, telemetry and overload, the `tmn` tool and the generated files (really built and run in Docker and on a cluster). Every finding was reproduced before it was fixed and has a regression test in an `audit2-*.test.ts` file.
- **Decisions:**
  1. **The route is chosen from the path the request address holds, on plain HTTP and on TLS.** ADR-197 set `handler.standardHostname: false`, which reads the path from a fixed offset; under TLS served by Bun that offset is inside `https://`. The offset now follows the listener, and the first request hook answers `400 INVALID_HOST` when the router's path start differs from the true one (a missing, empty or malformed `Host`).
  2. **Hooks that return a promise are awaited like handlers** (extends ADR-197 decision on handlers), and a route's `public`, `csrf`, `rateLimit`, `bodyLimit` and validation are read from the route that answers: its own method first, `GET` for `HEAD`, `ALL` last.
  3. **`x-timeout-ms` counts only with a valid service token** (ADR-123); `apiProxy()` and the forwarder drop a visitor's value.
  4. **`transaction()` does not start for a request nobody waits for** (already answered 408, or the client hung up).
  5. **Storage keys are checked in core for every provider** and again in the Azure, S3 and GCS plugins: no `.` or `..` parts, no leading slash, no backslash or control characters. Error `INVALID_STORAGE_KEY`.
  6. **A job's tenant comes only from the caller's context, is validated, and with `SERVICE_SECRET` is signed** with the job name and a hash of the payload, as messages are (ADR-121, ADR-197). Reserved keys in a payload are removed. `JOBS_UNSIGNED_TENANT_UNTIL=<time>` lets older jobs through for one deploy window.
  7. **With `SERVICE_SECRET`, published messages are signed and only a signed message completes or fails a saga step** (ADR-196 closed the HTTP side). `SAGAS_UNSIGNED_REPLIES_UNTIL=<time>` for upgrades.
  8. **Schema per tenant searches the tenant's schema only.** `tenant.sharedSchemas` names schemas every tenant shares (`['public']` gives the earlier behaviour). The schema's existence is checked in every transaction. Strict by default because a silent fallback is the failure this option exists to prevent; the error names the option.
  9. **`resource()` filters by tenant on every dialect** when the table has the tenant column, besides row-level security; `shared: true` for a table every tenant shares.
  10. **Realtime room keys always carry the tenant part,** so a room outside a tenant never equals a tenant's room. **Connections end with their login** (`AuthSession.expiresAt`, set by the jwt, api-keys and Better Auth plugins) and **`realtime.disconnect({ userId, tenantId? })`** ends a user's sockets and streams on every instance; Better Auth calls it on sign-out, ban and the like. Caps: 100 rooms per socket, 100 sockets per user per instance.
  11. **Incoming trace context is believed only from a service** (`trustIncomingTrace` on `@temenosjs/opentelemetry` to believe a front proxy). Errors on spans are cleaned like errors in logs. Redaction matches credential words inside names, and passwords inside addresses.
  12. **The `http` client follows a redirect to another origin without the caller's headers and never with a body.**
  13. **`tmn`:** tightens ADR-200 and ADR-198. A hand-over goes only to the `temenos` of the project the command runs in (a `package.json` that lists it, the package's own name, a command file inside it, a folder others cannot write to); `--version`, `--help`, bare `tmn` and `tmn new` load no project code; `TMN_NO_HANDOVER=1` turns the hand-over off and `TMN_TRUST_DIR` names a folder to trust. A skill installs without a question only from a real `@temenosjs/*` install; with no terminal and no `--yes` the answer is no.
  14. **Generated files:** images hold only their own service and no key, token or dump files (`.npmrc` as a build secret); production Compose gives each service its own database role and passwords for Redis and the broker, all required; Kubernetes and Helm get a default-deny NetworkPolicy with per-service egress and images under `registry.invalid` until a registry is set; `*_URL` variables are no longer dropped.
  15. **Start-up checks in production:** a named service needs a strong `SERVICE_SECRET`; `oauth()` needs `APP_URL` or `baseUrl`; an ops token under 8 characters is refused; a localhost Better Auth address logs an error.
- **Smaller:** login limits of Better Auth by the account each route reads, more of its routes guarded; dashboard rank rule on every changing route; API key with an unreadable expiry is expired; JWT `exp` must be finite; mail recipients one address per entry; outgoing webhooks share the sender fairly between owners and pause failing endpoints; bounded in-memory stores (a running rate-limit window is never dropped); length guards before slow format checks; `ai.generate` drops undeclared properties and `ai.stream` has a size cap; Sentry sends no breadcrumbs or trace headers by default; terminal control characters stripped from everything `tmn` prints from storage.
- **Round two** (three testers against the fixes; all held): text is cut at 16,384 characters before it is cleaned for the log (the patterns cost more than the length on hostile text); a client made with `http.create({ baseUrl })` refuses a path that leaves the base, and a full address of another origin goes without the client's own headers; `transaction()` is skipped for a client that hung up only when the request stood in the queue for a connection (a request served at once may have done outside work the transaction records); a stream that is still opening hears `realtime.disconnect()`; an example value or an unfilled `${...}` is refused as `SERVICE_SECRET`; `TMN_TRUST_DIR` written in a `.env` file of the folder does not count; more secret file names in the image ignore list.
- **Left open, with the reason:** a periodic re-check of open sockets (the expiry and `disconnect` cover the cases found); queries outside `transaction()` in a schema-per-tenant app (the plugin cannot scope a pooled connection; an error is logged when names collide); replay of an old, genuinely signed saga reply by someone who can write to the broker; errors inside a `Response` body stream still reach stderr; the ORM plugins other than Drizzle have no tenant handling (documented); the release workflow's publish job split (the owner's repository settings).
- **Not live-tested:** NetworkPolicies on a cluster after the change (unit tests only), the Helm chart (no `helm` here), MongoDB and RabbitMQ variants of the production Compose.

## ADR-202: The public benchmarks compare with other frameworks (2026-12-23)
- Status: accepted. Asked by the owner on 2026-12-23 ("also compare with nest js express js and any other js frameowkrs"). Changes the scope of ADR-194 and the rule against naming other frameworks, for the benchmarks only.
- **Context:** people who choose a framework ask how it does against the one they know. A comparison is only worth having if the authors of the others would call it fair.
- **Decisions:**
  1. **Express, Fastify, Hono, Koa and NestJS**, the widely used ones for an HTTP API, next to plain Bun and plain Elysia. NestJS runs on both of its adapters, Hono on both runtimes. AdonisJS is out: its ORM would change the queries.
  2. **Each on the runtime most people use it with**, named beside every result, and the newest stable version of each. The page says that a difference is framework, runtime and packages together.
  3. **The packages people use with it** for login, limits, headers, logs and metrics, not code of ours. Settings that make one faster without doing less are on (Postgres.js instead of `pg`, Redis commands and log lines sent together, no `ETag`, Fastify's token cache).
  4. **Eight seconds of load before the first measurement** of a process. With two, Node was measured before it had compiled its code and came out at about half its speed.
  5. **A route with a new login on every request**, because the variants that remember a verified token would otherwise win on that alone.
  6. **Results sorted from best to worst, all in one grey but ours.** The text names what is faster than Temenos JS.
  7. `tools/benchmarks/frameworks` is not a workspace: its packages stay out of the repository's lockfile, audit and version checks.
  8. **A login key is given as a key, not as text,** in every variant. As text, `jsonwebtoken` first tries to read a public key from it on each request, which made Express, Koa and NestJS look up to 1.6 times slower than they are.
- **Known limits of this run:** the machine stopped in round 4 of the `parts` suite, so that table is from three rounds. Its second table (the parts on a route with a query) was too noisy to show and is gone.
- **The rule stays elsewhere:** guides, READMEs, TSDoc, the AI kit and code name no other framework. The test on `llms-full.txt` leaves out the Benchmarks page only.
- **Not covered:** more than one core, a database across a network, other runtimes for Express and NestJS (both can run on Bun).
