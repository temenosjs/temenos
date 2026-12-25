# Progress

Current phase: 7b — More databases and plugins (then 8 — Docs & release)
Last updated: 2026-12-14

Task lists and exit criteria come from `.claude/skills/temenos-build/references/phases.md`.
No example or reference apps: features are proven with test fixtures.

## Phase 0 — Spike (closed 2026-12-09)

Goal: answer DESIGN §26 before building on assumptions. Code in `spikes/` may be thrown away.

- [x] Repo setup done (`repo-setup.md`)
- [x] Record current versions of Bun, Elysia, `@elysiajs/eden`, `@elysiajs/openapi`, TypeBox,
      Drizzle, drizzle-typebox, Better Auth, Zod, pg-boss in `design/VERSIONS.md`
- [x] Spike 1 — macros: `role`, `public`, `errors`, `rateLimit` as Elysia macros with full typing;
      check they compose across `.use()` and in plugins
- [x] Spike 2 — Eden: a `routes()` factory and a `resource()`-style generic factory keep full
      Eden types (type test that fails on `any`)
- [x] Spike 3 — typed errors: per-status error schemas in `response` so Eden sees
      `error.value.code` as a union; OpenAPI shows them
- [x] Spike 4 — responses: Date → ISO, response-schema field filtering, 201 for POST; which are
      native in Elysia and which need `mapResponse`
- [x] Spike 5 — AsyncLocalStorage request + transaction context; benchmark vs plain Elysia;
      target < 3% throughput loss
- [x] Spike 6 — TypeBox custom keywords (`pii`, `encrypt`) survive validation and OpenAPI
- [x] Spike 7 — Zod via Standard Schema: validation + OpenAPI output quality, `.meta()`
- [x] Spike 8 — jobs/listeners registration style (module option vs service-file plugin)
- [x] ADR for each spike; DESIGN.md updated where the design changes (user approval for API changes)

**Exit:** every §26 question has an ADR; user approved any API change.

---

## Phase 1 — Core (`packages/temenos`) (closed 2026-12-09)

- [x] Request context (AsyncLocalStorage): requestId, user, tenant, transaction, outbox
- [x] `createApp()` shell: options (`timezone`, `docs`) validated at startup and kept per app,
      request context installed
- [x] Wire into `createApp()` as each lands: error handler, logger, validation defaults, response
      defaults, macros, OpenAPI (each of those tasks below includes its wiring)
- [x] `defineEnv` / `env`: startup validation, `secret`, `t.CommaList`, `t.Numeric`
- [x] `t` re-export + extras; `temenos/schemas`: Phone, Email, Url, IdParam, Pagination,
      DateRange, Money, rupees, formatMoney, paginated, transform, refine
- [x] Validation defaults (strip, coerce, trim) and the VALIDATION_FAILED format
- [x] Response defaults: ISO dates, field filtering, 201/204
- [x] Errors: `HttpException`, the built-in exceptions, `HttpStatus`, `errors({...})`, codes, global
      handler, Elysia error mapping, safe 500s, dev stack traces
- [x] `routes(prefix, options)` + macros: `public`, `role` (against a stub auth contract),
      `errors`, `timeout`, `cache`
- [x] Logger: JSON, requestId, levels, redaction of `pii`/`secret`/configured paths
- [x] OpenAPI: wrap `@elysiajs/openapi`; tags, error responses, security scheme, `hide`
- [x] Plugin API: `definePlugin` (all fields in DESIGN §19), version check, contract registry,
      namespacing, lifecycle ordering
- [x] Service proxies (`mail`, `sms`, …) with helpful errors when no provider is installed
- [x] Graceful shutdown
- [x] `temenos/time` with app timezone
- [x] `temenos/testing`: `testApp` (no DB yet), `testModule`, in-memory fakes for contracts

**Exit (fixtures):** a fixture app with two modules shows validation, typed errors, OpenAPI at
`/docs`, a fully typed Eden client (type tests), a fixture plugin adding routes + a contract
provider, and passing behavior tests for every Phase 1 default.

---

## Phase 2 — Data (`@temenos/drizzle` + core) (closed 2026-12-10)

- [x] `database()` wrapper: transaction-aware `db` via context
- [x] `transaction()` with nesting (savepoints)
- [x] DB error classifier: unique → DUPLICATE (+field), FK → REFERENCE_ERROR, not-null/check →
      400; `constraint` mapping from `errors({...})`
- [x] Columns: `timestamps`, `softDelete` (auto-filter), `version` + `updateVersioned`, `money`,
      `encrypted` (key handling finished in Phase 3), `audited`
- [x] `fromTable` (drizzle-typebox or successor), `listQuery`, `paginate`
- [x] `resource()`: `access`, `hide`, `filter`, `sort`, `search`, `input`, `operations`, overrides
- [x] `defineSeed`, `defineFactory`, `testApp({ database: 'rollback' })`
- [x] DB health check into `/ready`

**Exit (fixtures, real Postgres):** CRUD via `resource()` and custom service logic; duplicate →
409 DUPLICATE; mapped constraint → custom code; concurrent update → 409 STALE_VERSION; soft-deleted
rows hidden; rollback isolation between tests.

---

## Phase 3 — Auth & security (closed 2026-12-11)

- [x] Packaging smoke test: pack both tarballs, install them outside the workspace, and check every
      subpath import and that Eden types survive the package boundary (`bun run pack:smoke`)
- [x] Fix the `errors` macro's declared return so our `.d.ts` files satisfy Elysia's `MetadataBase`
      (ADR-034, ADR-035)
- [x] Auth contract finalized; `AuthUser` interface augmentation
- [x] `@temenos/better-auth`: mount handler, session → `user`, roles, `cookieBased`
- [x] `@temenos/jwt`
- [x] `role` macro; `resource()` `access` incl. `owner` and functions
- [x] Security headers, CORS (+ production safety check), CSRF for cookie sessions
- [x] Rate limiting (memory store; Redis store in Phase 4), `trustProxy`
- [x] `crypto`: hash/verify, encrypt/decrypt with key rotation; finish `encrypted()`
- [x] `verifyWebhook` guard (raw body signature + replay window) with provider presets
- [x] Body size limit, request timeout

**Exit (fixtures):** 401 without login, 403 wrong role, 403 non-owner, CSRF blocks cross-origin
cookie POST, 429 on rate limit, 401 on forged/replayed webhook, encrypted column round-trips.

---

## Phase 4 — Background & services (closed 2026-12-11)

- [x] `event`, `emit`, `on`; outbox + delivery after commit
- [x] Queue contract; `@temenos/pg-boss`; `job`, `queue.add/cancel`, retries, `key`
- [x] `cron` with distributed lock (Postgres advisory lock)
- [x] Mail contract; `@temenos/resend`; React Email templates; `mail.queue`; dev preview/print
- [x] SMS contract; `@temenos/msg91`; `sms.queue`
- [x] Storage contract; local provider; `@temenos/s3` (Bun S3); upload checks; `presignUpload`
- [x] `files` metadata table (owner, `pii` encryption); orphan cleanup; EXIF stripping; virus-scan hook
- [x] Cache contract; memory provider; `@temenos/redis` (cache, shared rate-limit store, webhook replay store). Locks and pub/sub over Redis: not built (Postgres locks and in-process events stay)
- [x] Contract test suites (`temenos/testing/contracts`) run by every provider (Cache, Mail, Sms, Storage, Queue; Auth/Database/ErrorTracker with their providers)
- [x] `@temenos/bullmq`, `@temenos/sentry` providers (both run their contract suites)

**Exit (fixtures):** event not delivered when the transaction rolls back; job retried; cron runs
once with two app instances; mail/SMS/storage pass contract suites; Redis on/off with no app code
changes.

---

## Phase 5 — Operations (closed 2026-12-12)

- [x] `/health`, `/ready`, `/metrics` (Prometheus), protect/disable via config (DB pool and queue depth metrics: later, needs contract hooks)
- [x] Redaction finalized (pii, secrets, Authorization/Cookie headers)
- [x] Idempotency keys (via cache contract)
- [x] `http` client (timeouts, retries, requestId forwarding) + `circuitBreaker`
- [x] Graceful shutdown verified under load
- [x] Benchmarks vs plain Elysia in `design/BENCHMARKS.md` (in process; the `wrk` socket re-run is pending until `wrk` is installed)

**Exit:** production checklist (`quality-gates.md`) passes on a fixture app. Met 2026-12-12; the binary-build item moved to Phase 6 (`tmn build --binary`), and the `wrk` socket re-run of the benchmarks is still open.

---

## Phase 6 — CLI (`tmn`, `temenos`) (closed 2026-12-12)

- [x] CLI skeleton (Bun), reads `temenos.config.ts`, `--json` and non-interactive flags everywhere
- [x] `tmn new` (prompts + flags), templates, first-run output
- [x] `tmn gen module|resource|job|event|error|guard` with AST-safe `app.ts` edits
- [x] `tmn add/remove <plugin>` with preview
- [x] `tmn dev|build [--binary]|start|test` (the binary starts and serves requests: last item of the Phase 5 production checklist, met 2026-12-12)
- [x] `tmn routes`, `tmn doctor`, `tmn graph`, `tmn openapi`
- [x] `tmn db generate|migrate|seed|studio` via the database plugin
- [x] `tmn eject <module>`, `tmn eject templates`
- [x] `tmn new plugin`, `tmn plugin check`; plugin-contributed commands
- [x] `tmn upgrade [--codemods]` (codemod runner; codemods ship with releases from 0.x on)

**Exit (CLI e2e tests in temp folders):** `bunx temenos new demo --yes …` → gen module, gen
resource, add plugin, migrate, test, build binary, run — all without hand-editing files. Met 2026-12-12 (`test/phase6-exit.test.ts`).

---

## Phase 7 — AI kit (DESIGN §22) (closed 2026-12-12)

- [x] `packages/temenos/ai/`: `AGENTS.md` template, skills (`temenos-new-app`, `temenos-feature`,
      `temenos-plugin`, `temenos-upgrade`, `temenos-debug`) — start from `assets/ai-kit/` in
      this skill and update them to the real, current API
- [x] `llms.txt` / `llms-full.txt` generated from the docs at build time, shipped in the package
- [x] `tmn ai install|update`; `tmn new` installs the kit (`--no-ai` to skip); `.claude/skills`
      link/mirror of `.agents/skills`; `CLAUDE.md` = `@AGENTS.md`
- [x] `tmn mcp`: MCP server exposing CLI operations as JSON tools (verify the current MCP SDK)
- [x] Plugins can ship a `skills/` folder; `tmn add` installs it
- [x] Agent evaluation (see `quality-gates.md` §AI kit): harness and acceptance tests built (ADR-077, `design/AI-EVAL.md`);
      Run 1 Claude Code (Opus) 16/16; Runs 2 and 3 (2026-12-14) Sonnet and Haiku, blind, 16/16 each, 15 kit gaps fixed.
      Another vendor's agent (Codex, Gemini) is **still open**: none can run in this environment.

**Exit:** both agents produce an app that passes `tmn doctor` and the eval's acceptance tests
without the user writing code; findings fed back into the skills. Met for one agent (Claude Code, 16/16, no
user-written code); the second agent's run is carried into Phase 8 (owner's decision, 2026-12-12).

---

## Phase 7b — More databases and plugins (before Phase 8; ADR-078 and ADR-079, accepted)

Databases (ADR-078):
- [x] `@temenos/drizzle/mysql`: dialect entry (columns, classifier, outbox, files, `tryLock` via `GET_LOCK`), rollback tests. Runs the same 14 tests on MySQL 8.4 and MariaDB 11. The AI kit and `tmn new` come with the `--database` task.
- [x] `@temenos/drizzle/sqlite` (bun:sqlite, libsql/Turso): same; `tryLock` absent, single-instance warning. 35 tests over three setups (bun file, bun memory, libsql file). Not yet: a real Turso server run, `tmn doctor` text.
- [x] `tmn new --database mysql|sqlite`; `tmn db` per dialect; `tmn doctor` explains each degraded part
- [x] `@temenos/prisma` (contract only): nested transactions, `ping`, classifier (P2002, P2003), cron lock, outbox, rollback tests, `tmn db` via `prisma migrate` Postgres only for now; `tmn add prisma`, `tmn db` via `prisma migrate`; 16 plugin tests plus a CLI end-to-end. `tmn new --database prisma` and Prisma on MySQL/SQLite are not done.
- [x] `@temenos/kysely`: same contract. Postgres only for now; `tmn add kysely` (no `tmn db`: Kysely has no migration tool); 16 plugin tests plus a CLI end-to-end
- [x] Postgres serverless drivers (Neon, PlanetScale, Supabase) as `@temenos/drizzle` driver options. The plugin takes any Drizzle Postgres client: tested over bun-sql, node-postgres, postgres.js and Neon serverless (local WebSocket proxy); neon-http says why it cannot; no API change. Hosted runs: `test/hosted.test.ts` (opt-in, design/HOSTED-TESTS.md) runs in CI (`hosted-databases`): Neon on every run against a throwaway Claimable Neon database (first real run 2026-12-19, PR 84: 10 pass over the serverless driver and node-postgres); Supabase, PlanetScale and Turso run once their secrets are added
- [x] Read replicas: optional `replica` client on `database()`; reads outside a transaction use it. `database(primary, { replica })`, a request reads the primary after it writes (owner approved the API 2026-12-12); Drizzle and Kysely shapes
- [x] Multi-tenant helpers (row-level `tenantId` filter, schema-per-tenant). `createApp({ tenant })` + resolvers, `currentTenant()`/`withTenant()`/`requireTenant()`, `drizzle(db, { tenant: { rls, schema } })`, `tenantId()`/`tenantPolicy()`; Postgres row-level security and schema per tenant (owner chose RLS + resolver option 2026-12-13)
- [x] `@temenos/mongodb` (contract only; no `resource()`, migrations or foreign-key errors). `database()` from the package adds the transaction session to collection calls (owner chose 2026-12-13); outbox/files collections; cron lock document; `tmn add mongodb`; 19 plugin tests against a one-node replica set; real Atlas not tested

Other plugins (ADR-079):
- [x] Mail: `@temenos/smtp` (nodemailer 10; 10 tests against an in-process SMTP server); SMS: `@temenos/twilio` (HTTP, text or Content templates; 8 tests). `tmn add smtp|twilio`; `tmn new --mail smtp` not done; real SES/Twilio accounts not tested
- [x] Storage: `@temenos/gcs` (JSON API, service account or metadata-server token, V4 signed links; 17 tests against fake-gcs-server), `@temenos/azure-blob` (Shared Key, SAS links; 15 tests against Azurite, which checks the signatures). `tmn add gcs|azure-blob`. Real Google and Azure accounts not tested; GCS signed links checked against the documented algorithm only (the emulator does not verify them)
- [x] Queue: `@temenos/sqs` (AWS SDK; 13 tests against ElasticMQ), `@temenos/rabbitmq` (amqplib 2, delay ladder, reconnect checked by restarting the broker; 11 tests). Owner chose 2026-12-13: `schedule` optional on the Queue contract (cron falls back to timer + database lock), `cancel` throws, tiered wait queues. `tmn add sqs|rabbitmq`. Real AWS not tested
- [x] Cache: `@temenos/memcached` (memjs; counters are atomic so rate limits and replay hold across instances; 12 tests against Memcached 1.6), `@temenos/cloudflare-kv` (REST, no SDK; no `increment`; 12 tests against a stand-in server written from the docs). `tmn add memcached|cloudflare-kv`; real Cloudflare not tested
- [x] Auth: `@temenos/oauth` (Google, GitHub; signed-cookie session; `onLogin`; 13 tests against stand-in providers) and `@temenos/api-keys` (hashed keys; `tmn add api-keys` writes the table for Postgres/MySQL/SQLite and helpers; 9 tests + a sqlite end-to-end). `tmn add oauth|api-keys`. Owner chose 2026-12-13: signed cookie, app callback, separate packages. Real Google/GitHub not tested; both cannot be installed together (one Auth provider per app); `tmn new --auth` and Mongo API keys not done
- [x] Observability: new `Tracing` contract in core (ADR-080; owner approved 2026-12-13) and `@temenos/opentelemetry` (OTLP/HTTP, bundled SDK). Spans for requests, outgoing `http` (sends `traceparent`), `transaction()` and job runs; `traceId`/`spanId` in logs. 6 core tests + 8 plugin tests (real OTLP exporter against a local collector). `tmn add opentelemetry`. Not traced: mail/SMS/storage/cache/listeners; trace not carried through queues; real backend not tested
- [x] Search: new `Search` contract (ADR-081; owner chose `defineIndex` + `search.query/upsert/remove` + `indexOn`/`removeOn` helpers, 2026-12-13), memory provider in core, `@temenos/meilisearch` and `@temenos/typesense` (REST, no SDK; each 12 tests incl. the shared contract suite against the real servers in Docker). `tmn add meilisearch|typesense`. Not done: reindex command, highlights, typo/synonym settings, geo, real cloud accounts
- [x] Payments: new `Payments` contract (ADR-082; owner chose hosted checkout, a plugin webhook route that emits events, and no stored payments, 2026-12-13): `payments.checkout/get/refund`, events `PaymentSucceeded`/`PaymentFailed`/`PaymentRefunded`; `@temenos/stripe` (Checkout Sessions) and `@temenos/razorpay` (Payment Links), each with a `verifyWebhook` route (de-duplicated by event id) and 14-15 tests against stand-in servers written from the docs (no emulator exists; no real account was used). `tmn add stripe|razorpay`. Not done: subscriptions, saved cards, payment methods choice, payouts, Razorpay Orders/Checkout.js flow, real-account runs
- [x] Feature flags: new `Flags` contract (ADR-083; owner chose `defineFlag` + `flags.enabled/value`, environment provider in core, on/off plus per-user percentage rollout, 2026-12-13). `FLAG_<NAME>` env provider is the default, `memoryFlags` for tests; no provider plugin yet (Unleash, Flagsmith, GrowthBook would implement `Flags`)
- [x] Realtime: new `Realtime` contract (ADR-084; owner chose SSE only, `defineChannel` + `realtime.publish/stream`, contract with an in-process provider, 2026-12-13). Typed channels, targeting by user or tenant, keep-alive, slow-client cut-off, streams closed at shutdown. Not done: WebSocket, replay with `Last-Event-ID`, a Redis provider for several instances
- [x] i18n for error messages (ADR-085; owner chose a catalog keyed by error code, `Accept-Language` with an optional `resolve`, error responses only, 2026-12-13): `createApp({ i18n })`. Not done: a public `translate()` for mail and jobs, validation field messages, built-in translations of the framework's own messages

Per item: verify the library's API against installed types, contract suite, fixture, `tmn add` spec, docs, AI kit, changeset.
Exit: DESIGN §3/§10/§11/§12 updated, `tmn new` and `tmn doctor` know every provider, all gates green.
- 2026-12-13: Phase 7b exit check run (ADR-086): DESIGN fixed (§9 i18n, §11 providers, §21), `tmn doctor` `providers` check, `tmn new --auth oauth|api-keys --cache memcached --mail smtp`; every other provider is `tmn add` (owner chose this scope). All gates green. Waiting for the owner to confirm closing Phase 7b.

## Phase 8 — Docs & release

- [x] Docs site (VitePress, ADR-087): themed per site-design, sidebar from the guides, local search, all 41 guides with their tested snippets, API reference from TSDoc (TypeDoc, one section per entry point and plugin), generated CLI, defaults, environment variables, error codes and plugins pages, `llms.txt`/`llms-full.txt` served and shipped, CI job that builds it (dead links fail). Hosting and domain are not chosen (build only, owner's choice)
- [x] Docs content, get started pages (2026-12-13): Installation, Your first API (tutorial with tested snippets in `docs/snippets/tutorial`), Project structure, Build with AI; the site's Docs link opens Installation
- [x] Docs content, concepts (2026-12-13): Philosophy, Request lifecycle (order checked against a running app: rate limit, login, role, validation), Plugins and contracts, Transactions and context, Elysia underneath (tested snippet)
- [x] Docs content, plugins (2026-12-13): one page per official plugin, generated from its README and `tmn add` spec (`docs/reference/plugins/<name>`, sidebar by contract), and a Write and publish a plugin walk-through
- [x] Docs content, operations (2026-12-13): Authorization (tested snippet), Deployment (no Dockerfile or deploy command exists, said so), Upgrading, FAQ, and a generated Changelog (unreleased changesets)
- [x] Docs content, reference and recipes (2026-12-13): Route options (every macro, from `macros.ts`), MCP tools (generated from the server's tool list), Recipes (two tested: borrow once with an idempotency key, daily overdue digest with cron and mail)
- [x] Docs site features (2026-12-13): response block (any JSON answer with `statusCode` and `error` gets a "Response · 409 Conflict" header), page chips ("Copy page for AI" copies the guide as markdown written at build time next to the page; "Since x.y" from a `since:` front matter value, no page uses it yet). Not done: version switcher (one version exists; needed with the second release); chips sit above the title because the theme has no slot under it; "Copy page for AI" does not work in `docs:dev` (the markdown is written by the build)
- [x] Docs: look at every page in a browser, fix what looks wrong (2026-12-13; headless Chromium: all 530 pages checked by script at desktop and phone width; the 94 guide, reference and plugin pages looked at, the API pages sampled). Fixed: unreadable untagged code blocks, syntax colours per the site design, code panels invisible in dark mode, wide tables overflowing, `{{…}}` vanishing from inline code, chips now under the lead, lead size leaking into other paragraphs, feature card borders, empty table header bars, `README.md` published as a page, API "Defined in" link text, long names in the API sidebar, `tmn new plugin` usage line. Then redesigned at the owner's request: home, plugin catalog and plugin pages, reference pages, header, sidebar, search
- [ ] `0.1.0` on the `next` tag via `temenos-release` — only with the user's approval. Versioned and rehearsed, release workflow ready (ADR-088 to 090); waiting for the `NPM_TOKEN` secret and the owner's approval
- [ ] Fix-up `0.x` releases from real usage
- [x] API review against DESIGN.md; freeze the plugin API (2026-12-14): `design/API-REVIEW.md` (every export of the 41 entry points), ADR-095 (`api/*.api.md` reports, `bun run api:check` in CI), ADR-096 (freeze rules). DESIGN §3 fixed to match what ships
- [ ] Apply the API review in `temenos` 0.3.0 (ADR-096): removals, rename, `WebhookGuard`, type additions, `Duration` widening, AI kit and docs. Only after 0.2.0 is published
- [ ] `1.0.0` with the user's approval

**Exit:** `temenos@1.0.0` on npm, docs live, AI kit matches the released API.

## Microservices (1.x) — after 1.0 (ADR-092, proposed)

Design: `design/MICROSERVICES.md` (§18 phases, §19 owner decisions). All additive to 1.0.
**M0 is done (run early). M1 started 2026-12-16, after `temenos@1.0.0` was published.** §19 decisions answered 2026-12-15: NATS first, gateway later, Compose only in M7, default numbers kept.
Same workflow as the core build: tests first, fixtures only, quality gates, changesets, ADRs.

**M0 — Spikes**
Spikes run early as research (owner, 2026-12-14): `design/MICROSERVICES-M0.md`, ADR-097 to ADR-103 (proposed).
- [x] Eden types across workspace packages (service A imports B's `App` type): type-check time and correctness
- [x] NATS JetStream semantics vs the Broker contract (consumer groups, ack, redelivery, ordering, DLQ)
- [x] Postgres broker throughput and latency (cloud container; re-run on the benchmark machine before M2 sign-off)
- [x] Outbox relay design: polling vs LISTEN/NOTIFY; publish latency; behavior when the broker is down
- [x] Trace context through HTTP and message headers with OpenTelemetry on Bun
- [x] Saga state persistence and resume after crash
- [x] Gateway: combining several services' Eden types into one client
- [x] ADR per spike; owner approved the API changes and answered the §19 decisions (2026-12-15)
**Exit:** every [VERIFY] resolved.

**M1 — Workspace and typed HTTP**
- [x] `defineWorkspace`, `tmn new system`, `tmn gen service` (ADR-105, ADR-106)
- [x] `service<App>()` with location from env/workspace, timeouts, retries, circuit breaker, bulkhead (ADR-105)
- [x] Service identity + service tokens; `internal: true` routes (ADR-105)
- [x] Propagation: requestId, acting user, trace context (ADR-105)
- [x] `tmn dev --all` with combined logs (ADR-106; services not started are not proxied or stubbed)
- [x] `tmn doctor --system`: cross-service table imports, internal routes inventory (ADR-106)
**Exit (fixtures):** two-service fixture system; typed call, typed error, timeout, open circuit,
rejected call without a service token, acting user visible in the callee.

**M2 — Broker, outbox, inbox**
- [x] Broker contract + contract suite; in-memory broker for tests (ADR-108)
- [x] `@temenosjs/broker-postgres`, then `@temenosjs/nats` (ADR-109, ADR-110)
- [x] Outbox table + relay; inbox de-duplication; retries; DLQ; envelope; ordering keys (ADR-108, ADR-112)
- [x] `emit`/`on` routed to the broker for events exported from contracts
- [x] `tmn dlq …`; metrics: outbox lag, consumer lag, DLQ size (ADR-111, ADR-112)
**Exit:** no publish on rollback; duplicate delivery handled once; broker outage loses nothing;
poison message lands in DLQ and can be retried; both brokers pass the contract suite.

**M3 — Contracts and commands**
- [x] `packages/contracts` template; event `version`; `command`/`send`/`handle` (ADR-113)
- [x] `tmn contracts check|graph`; dual-version publishing *(ADR-113: against `contracts.json`, plus `update`; `alsoAs` on the definition)*
- [x] doctor: one handler per command, in its owner service
**Exit:** CI fails on a breaking contract change; v1 → v2 migration fixture passes.

**M4 — Sagas and read models**
- [x] `defineSaga` with steps, waitFor, undo, timeout, persistence, resume (ADR-114)
- [x] `readModel` + `tmn replay` (ADR-115)
- [x] `tmn sagas …` (list, show, retry)
**Exit:** saga fixture compensates on failure and timeout, resumes after crash; read model rebuilt by replay.

**M5 — Security and observability**
- [x] JWKS user verification across services; acting-user claims in messages (ADR-116)
- [x] Broker credentials/permissions generation (`tmn contracts permissions`, NATS)
- [x] `@temenosjs/opentelemetry` implements `Tracer`: traces across HTTP, broker, jobs, DB; `traceId` in logs
- [x] Message log redaction; optional payload encryption
**Exit:** one trace covers caller → loans → broker → notifications; a service can't publish to
another service's topic; PII absent from message logs.

**M6 — Gateway and testing**
- [x] `@temenosjs/gateway`: routing, auth at edge, rate limits, merged OpenAPI, combined client (ADR-117; shipped after the first microservices release, 1.1.0, as §19 asked)
- [x] `testSystem`, service fakes, saga runner, fault helpers (ADR-117)
**Exit:** fixture system tested end to end in one process; fault tests pass.

**M7 — Deployment, extraction, docs, release**
- [x] `tmn build --all`, `tmn gen infra --target compose` (probes, migration jobs, secret refs) (ADR-118); `--target k8s` (ADR-129); `--target helm`, NetworkPolicies, ServiceMonitor and PrometheusRule (ADR-133)
- [x] `tmn extract` with boundary checks, bridge and data migration plan (ADR-118; the plan is `EXTRACTED.md`, data moves by hand)
- [x] Docs: "Splitting into services" guide, messaging, sagas, contracts, deployment; AI kit skill (`temenos-microservices`)
- [ ] Release as 1.x minor with the owner's approval
**Exit:** fixture monolith → `tmn extract` → two services → generated compose stack runs and
passes the system tests; docs and AI kit updated.

## Devtools — `@temenosjs/devtools` (ADR-093, ADR-094)

Design and capability report: `design/DEVTOOLS.md`. Development-only package in `plugins/devtools`,
added with `tmn add devtools`. The core additions land before the 1.0 freeze (`temenos` 0.2.0).
Same workflow as the core build: tests first, fixtures only, quality gates, changesets, docs, AI kit.

**D0 — Core additions**
- [x] `defineEnv` collect mode + owner; inspect worker `env` mode; `describeEnv(cwd, { values })` in `temenos/cli` (ADR-093)
- [x] Dotenv sources read by Bun (`bun --env-file`); strip dotenv-loaded keys before `tmn` spawns a child
- [x] `tools` in `temenos.config.ts`, `defineTool`, lazy load, top-level tool commands, clash check (ADR-094)
- [x] `tmn dev` runs tool `dev` hooks with `DevContext.restart()`; graceful stop and respawn
- [x] DESIGN §3/§21, docs, AI kit and type tests updated; changeset (`temenos` minor)

**D1 — devtools v0.1: env editor**
- [x] Package skeleton `plugins/devtools` (`@temenosjs/devtools`, dev-only, default export is the tool)
- [x] Safeguards module: refuse in production, CI and containers (`TMN_DEVTOOLS_ALLOW_CONTAINER=1` for dev containers only)
- [x] `.env.local` writer: gitignore check, atomic `0600` write, Bun-compatible quoting (round-trip test), keeps other lines
- [x] `tmn env` table, `--json` (secrets masked), `tmn env set KEY=VALUE`, `tmn env unset KEY`, value from stdin
- [x] Dashboard from the `dev` hook: 127.0.0.1 only, own port, random URL token, Host + Origin checks, CSP, no secret ever sent
- [x] Restart: `.env.local` change → `ctx.restart()`
- [x] `tmn add devtools`: devDependency, `tools` entry in `temenos.config.ts`, `.gitignore` check
- [x] Docs page, plugin README, AI kit mention; changeset (`@temenosjs/devtools` 0.1.0)
**Exit:** every safeguard in DEVTOOLS.md §5.4 has a passing test; a fixture app under `tmn dev`
restarts with an edited value; a `tmn build` bundle contains no devtools code.

**D2 — Release**
- [ ] `temenos` 0.2.0 + plugins 0.1.1 + `@temenosjs/devtools` 0.1.0 through `release.yml` (owner approved, 2026-12-14)

**Later:** microservices panels in the dashboard (DLQ, sagas, traces): needs its own ADR (DEVTOOLS.md §6).

## Notes
- 2026-12-09: Starter pack created. Next task: repo setup (`.claude/skills/temenos-build/references/repo-setup.md`).
- 2026-12-09: Repo setup done: Bun workspaces, tsc 7 + Biome 2, Changesets (config written by hand, `changeset init` hangs non-interactively), docker-compose, CI, AI kit seeded. Next: record versions in VERSIONS.md.
- 2026-12-09: Versions recorded. Next: Spike 1 (macros).
- 2026-12-09: Spike 1 done (ADR-002, proposed: `currentUser()` for public routes needs approval). Next: Spike 2 (Eden).
- 2026-12-09: Spike 2 done (ADR-003). Next: Spike 3 (typed errors).
- 2026-12-09: Spike 3 done (ADR-004). Next: Spike 4 (responses).
- 2026-12-09: Spike 4 done (ADR-005). Next: Spike 5 (AsyncLocalStorage benchmark).
- 2026-12-09: Spike 5 done (ADR-006): behavior proven; <3% overhead within noise but not proven end to end, re-measure with wrk/oha in Phase 1/5. Next: Spike 6 (TypeBox custom keywords).
- 2026-12-09: Spike 6 done (ADR-007). Next: Spike 7 (Zod via Standard Schema).
- 2026-12-09: Spike 7 done (ADR-008). Next: Spike 8 (jobs/listeners registration).
- 2026-12-09: Spike 8 done (ADR-009, proposed). All spikes done. Open for the owner: approve ADR-002 (`currentUser()`) and ADR-009 (jobs/listeners via `.use()`), then update DESIGN. Next: close Phase 0 (ADR + DESIGN check, phase review).
- 2026-12-09: ADR-002 and ADR-009 approved by owner; DESIGN updated. Phase 0 exit criteria met, waiting for the owner to confirm closing the phase (then Phase 1).
- 2026-12-09: Phase 0 closed (owner confirmed). Current phase: 1. Re-measure ALS overhead with wrk/oha at Phase 1 exit.
- 2026-12-09: Phase 1: request context done (ADR-010, `currentUser` + `AuthUser` exported). createApp shell, `defineEnv` and `temenos/schemas` done (ADR-011, ADR-012; `fromTable`/`listQuery`/`StoredFile` come with Phase 2/4). Validation defaults and VALIDATION_FAILED done (ADR-013). Response defaults done (ADR-005 shipped as `elysia/response.ts`). Errors done (ADR-014). `routes()` + macros done (ADR-015). Logger done (ADR-016). OpenAPI done (ADR-017). Plugin API done (ADR-018). Service proxies done (ADR-019). Graceful shutdown done (ADR-020). `temenos/time` done (ADR-021). `temenos/testing` done (ADR-022). Phase 1 exit check run (ADR-023): all behavior criteria met; performance target not met for empty handlers (design/BENCHMARKS.md). Waiting for the owner to confirm closing Phase 1.
- 2026-12-09: Phase 1 closed (owner confirmed; overhead of ~23 µs/request on empty handlers accepted as known, re-measure in Phase 5). Current phase: 2. Next: `database()` wrapper (needs Postgres: `docker compose up -d`).
- 2026-12-09: Phase 2: `database()` wrapper done (ADR-024). Next: `transaction()` with nesting.
- 2026-12-10: Handoff (switched accounts, no chat history). Phase 2, task in progress: `transaction()`
  with nesting (savepoints). Working tree clean at `2a716a0`, nothing uncommitted. Already in place
  from ADR-024: internal `activeTransaction` / `withTransaction` in `src/database/database.ts`, the
  context `tx` slot as `Map<client, handle>`, and a test showing Drizzle's `tx.transaction` makes the
  savepoint. Still to do: the public `transaction()` export (DESIGN §3, under `temenos`); which
  database it opens when several are wrapped; nesting through savepoints; behavior outside a
  request/job; tests on real Postgres; ADR; docs and AI kit. Gates on 2026-12-10 after
  `bun install --frozen-lockfile` (the checkout had no `node_modules`): typecheck, lint (0 errors,
  77 warnings, all in `spikes/`), `bun test` (408 pass, 12 skip, 0 fail), test:types and build pass.
  `pack:check` fails because `npm` is not installed on this machine (an environment problem, not a code
  problem). Docker: `systemctl --user start docker-desktop`, then `docker compose up -d` with a
  `DOCKER_CONFIG` that has no `credsStore` and `currentContext: desktop-linux`. With Postgres up,
  `bun test` gives 418 pass, 0 skip, 0 fail (DB tests included).
- 2026-12-10: Phase 2: `transaction()` done (ADR-025): uses the app's `Database` provider, savepoints that take turns (parallel savepoints lost data on Postgres), `@temenos/drizzle` created with `drizzle(db)`. Fixed in core: inside a transaction the app logger/registry were lost. `pack:check` still needs `npm` on this machine (checked with `bun pm pack --dry-run` instead). Next: DB error classifier.
- 2026-12-10: Phase 2: DB error classifier done (ADR-026): provider `classify` (Postgres in `@temenos/drizzle`, SQLSTATE from `errno` or `code`), core maps to DUPLICATE/REFERENCE_ERROR/400, `constraint` entries found from the app's routes. Next: columns (`timestamps`, `softDelete`, `version` + `updateVersioned`, `money`, `encrypted`, `audited`).
- 2026-12-10: Phase 2: columns done (ADR-027): `@temenos/drizzle/columns` with `timestamps`,
  `softDelete` + `notDeleted`, `version` + `updateVersioned` (409 STALE_VERSION, concurrent renames
  tested), `money`, `encrypted` (AES-256-GCM, sync `node:crypto`; key handling still provisional
  until Phase 3) and `audited(users)`. Added to core with the owner's approval: `provider(Contract)`
  (DESIGN §3 and §11 updated) — a plugin had no way to read a provider, which `updateVersioned`
  needs and Phase 4's plugins will need too. The soft-delete auto-filter lands with `paginate()` and
  `resource()`: Drizzle has no global filter, so hand-written queries use `notDeleted(table)`.
  Next: `fromTable` (check for a drizzle-typebox successor), `listQuery`, `paginate`.
- 2026-12-10: Phase 2: `fromTable` / `listQuery` / `paginate` done (ADR-028). `drizzle-typebox` 0.3.3
  is still the latest stable (a 1.0.0-beta exists under the `beta` tag); VERSIONS.md updated.
  `listQuery` stays in `temenos/schemas`; `fromTable` and `paginate` moved to `@temenos/drizzle`
  with the owner's approval (DESIGN §3, §10, §11 updated) — core must not import an ORM (ADR-024).
  Found and handled: Elysia does not parse `?filter[x]=` (folded in `elysia/validation.ts`),
  drizzle-typebox needs Elysia's TypeBox instance or dates do not validate, and it maps every
  `customType` to `t.Any()`. The `softDelete()` auto-filter ADR-027 deferred now lands in
  `paginate()`. Next: `resource()`.
- 2026-12-10: Re-measured with `wrk` (built from source; `bench/wrk.sh` + `bench/layer-server.ts`).
  The Phase 1 "23 µs" was a measurement artifact: `bench/load.ts` capped plain Elysia at 72-78k rps
  where wrk sustains 215k, so it measured the generator, not the server. Real cost over plain Elysia
  is 4.7 µs (GET) and 5.4 µs (validated POST); validation (1.75), logging (1.27) and the request
  context (1.18) are 80 % of it, while the four features an app may not use cost 0.46 µs combined.
  ADR-029 accepted as option D (no route-level compilation). DESIGN §26.5 and `quality-gates.md` now
  carry a budget of < 10 µs per request instead of "< 3 % throughput loss". Phase 2 is unaffected;
  next task is still `resource()`.
- 2026-12-10: Profiling spike (`spikes/profile/`, ADR-030 proposed). Top cost found: `validationDefaults`
  makes Elysia parse cookies on every request (~0.69 µs; `parseCookie` is 16.9 % of its CPU profile and
  absent from plain Elysia's). Also: an empty `onAfterResponse` costs 0.62 µs, and the log fields object
  is built before the level check (~660 B/request thrown away at `level: 'silent'`). No leak — apparent
  heap retention was GC lag, gone after five GC passes. Floor estimate ~3.8 µs with logging on, against
  the <10 µs budget. No framework code changed; next task is still `resource()`.
- 2026-12-10: ADR-030 accepted; fix 2 implemented. The cost was not the validation transform but one
  line of its `onError`: a rest-spread context passed into `locatePropertyError`, which made Elysia
  build the full context (cookie jar included) on every request of every route. Naming the two
  properties it needs cut the validation layer from +1.75 to +0.36 µs over a socket and the whole
  framework from ~4.7 to **3.92 µs** over plain Elysia (budget < 10 µs). No behaviour change; the
  `/loans?page=0` test covers the path. Fixes 1, 3, 4 and 5 of ADR-030 not taken. Next: `resource()`.
- 2026-12-10: Phase 2: `resource()` written and proven (ADR-031): 14 tests on real Postgres cover the
  five routes, `hide`/`filter`/`sort`/`search`, `access` (401/403, roles, `{ owner }`), `operations`
  and overriding a generated route. Placement in `@temenos/drizzle` approved by the owner (ADR-028's
  reasoning). **Not exported yet**: `tsc` cannot serialise the inferred Elysia chain into the
  package's `.d.ts` (TS7056); exporting the four internal types it names clears TS2883 but not
  TS7056. `src/resource.ts` is excluded from the build until a type-size spike solves it, so the
  task stays unchecked and the Phase 2 exit criterion 'CRUD via resource()' is still open.
  Found on the way: a hidden NOT NULL owner column made `create` impossible, so owner columns are
  now server-filled from `currentUser()`.
- 2026-12-10: Phase 2: `resource()` shipped (ADR-031). The `.d.ts` blocker was the **list route
  alone**, not route count (one route failed like five, so a `.use()` split would not have helped)
  and not `routes()` (returning the base emitted cleanly): `ListQuerySchema` types every filter
  field by indexing the item schema, which is itself a conditional over the table. A resource now
  declares a compact `ResourceQuery` type; the runtime schema still comes from `listQuery()`, so
  only per-column `filter` typing is lost. Four core types exported with the owner's approval
  (`Duration`, `CacheOptions`, `ErrorResponses`, `ErrorsInput`) — any plugin building on `routes()`
  needs them. DESIGN §3 and §7 updated; guide + tested snippet + AI kit done.
  Next: `defineSeed`, `defineFactory`, `testApp({ database: 'rollback' })`.
- 2026-12-10: Phase 2: seeds, factories and rollback testing done (ADR-032). `defineFactory` and
  `defineSeed` are in `@temenos/drizzle` (owner-approved, ADR-028's rule); rollback stays in core
  because it only uses the `Database` contract. `defineFactory(db, table, builder)` takes `db`
  first — a factory runs outside a request, where `provider(Database)` cannot resolve, and the
  wrapped `db` follows the open transaction, which is what makes rollback undo factory rows.
  `t.ready()` added to DESIGN §20: without it only requests join the transaction and fixtures
  commit silently. Two AsyncLocalStorage traps found and documented in the ADR (`enterWith` does
  not reach the caller after an `await`; the plugin-starting request must run inside
  `runWithContext` or it steals the test's context). `docker-compose.yml` now sets
  `max_connections=300`: 77 concurrent test files with pooled clients exceeded the default 100 and
  failed 9 unrelated tests with "sorry, too many clients already".
  Next: DB health check into `/ready`, then the Phase 2 exit review.
- 2026-12-10: Phase 2: DB health check done (ADR-033) — `drizzle(db)` declares `health` (one
  `select 1`), which `checkHealth()` already collects from every started plugin. The `/ready`
  route itself is a Phase 5 task; this supplies what it will read. **Every Phase 2 task is now
  checked**: next is the phase exit review against the exit criteria (real Postgres).
- 2026-12-10: Phase 2 exit review: all six criteria met, each proven by running its own test on real
  Postgres — CRUD via `resource()` (14 tests) and custom service logic (`transaction.test.ts`),
  duplicate → 409 DUPLICATE, mapped constraint → ALREADY_BORROWED, two concurrent renames → one 409
  STALE_VERSION, soft-deleted rows hidden, rollback isolation between tests. Gates: typecheck 3/3,
  556 pass / 0 fail / 0 skip, test:types, lint 0 errors, build 2/2. **Phase 2 closed (owner
  confirmed). Current phase: 3.** First task is a packaging smoke test, before any auth work:
  `pack:check` has never run (no npm on this machine), so the exports map, the subpath imports and
  whether Eden types survive a real install are all unverified under three phases of code.
  Left open deliberately, recorded in the ADRs: `resource()` bodies type as `unknown` and `filter`
  is untyped per column (ADR-031); `encrypted()` key handling finishes in this phase (ADR-027);
  `updateVersioned` answers 409 for a row deleted meanwhile; and the vetoable choices in ADR-027 and
  ADR-031 (`audited(users)`'s shape, server-filled owner columns, prefix from the table name) stand.
- 2026-12-10: Phase 3: packaging smoke test done (ADR-034, `bun run pack:smoke`). Packaging is
  sound: the tarballs install outside the workspace, every subpath imports, the app serves
  requests, and the `@ts-expect-error` guards fire — so Eden types survive the package boundary,
  which the 31 KB `resource.d.ts` was most at risk of losing. Found what three phases of
  `bun pm pack --dry-run` could not: under `skipLibCheck: false` our own `.d.ts` files fail
  Elysia's `MetadataBase` constraint (macros, routes, resource), from one line — the `errors`
  macro's declared return. Harmless at run time and under the default `skipLibCheck: true`, but a
  defect in shipped types; it is now the next task. Next: that fix, then the auth contract.
- 2026-12-10: Phase 3: `.d.ts` defect fixed (ADR-035). The `errors` macro declares
  `{ response, seed?: undefined }` — `seed` is Elysia's own dedup hint, never set at run time, and
  exists only to give the type one member in common with `MacroProperty`, whose members are all
  optional. The obvious fix (intersecting with the whole `MacroProperty`) was rejected: it widens
  the route options enough that an unknown one stops being a type error, which the existing
  `routes.types.test.ts` caught. `pack:smoke --lib-check` now exits non-zero on our own `.d.ts`
  errors; a type test in the repo cannot catch this, because the weak-type rule only fires on the
  written-out type. Next: the auth contract and `AuthUser` augmentation.
- 2026-12-10: Phase 3: Auth contract finalized (ADR-036). `getSession` returns
  `{ user, session? }` (new `AuthSession` type) as DESIGN §12 always said; `roles(user)` is now
  actually consulted by the `role` option and `resource()`'s `access` — it was declared and never
  called, so a provider keeping roles in a join table had no way in. `mount()` removed with the
  owner's approval: a provider registers on the first request, by which time routes are compiled,
  and `definePlugin`'s `routes` field already does it properly at `.use()` time. `cookieBased`
  stays for the CSRF task. Augmentation already worked; the type test now covers the contract too.
  Next: `@temenos/better-auth` (its routes go in the plugin's `routes` field).
- 2026-12-10: Phase 3: `@temenos/better-auth` done (ADR-037). Verified against the real package
  (1.7.30) as DESIGN §12's [VERIFY] asked: `auth.handler`, `auth.api.getSession({ headers })`,
  `auth.$context.runMigrations()`, running on `bun:sqlite`, so the tests use a real Better Auth
  rather than a fake (`better-auth/test` needs vitest, which this repo does not use). Its routes
  are mounted by the plugin's `routes` field as a plain Elysia instance — they are the login, so
  `routes()`' login-by-default would be circular. No `roles()`: Better Auth's admin plugin puts
  `role` on the user and the contract already reads it. **Core bug found and fixed:** response
  defaults rewrote any POST answering 200 into 201, including a mounted third-party handler's, so
  Better Auth's sign-up returned 201 and its own SDK would have broken; a handler that returns a
  `Response` is now left alone. Next: `@temenos/jwt`.
- 2026-12-10: Phase 3: `@temenos/jwt` done (ADR-038). `jose` 6.3.1 (zero deps) rather than
  hand-rolled: JWKS and key rotation mean security-critical verification we should not write
  ourselves. Claims become the user (`sub` is the id, other claims ride along, so a `role` claim is
  the role); a forged, expired or `alg: none` token is nobody, never a 500. `sign()` added with the
  owner's approval for apps that run their own login. **The Auth contract generalized**: the second
  provider needed no change to it, `roles()` stayed unnecessary, and having removed `mount()`
  (ADR-036) was vindicated — a JWT provider has nothing to mount.
  Next: the `role` macro and `resource()`'s `access` including `owner` and functions.
- 2026-12-10: Phase 3: `role` macro and `resource()` access closed out (ADR-039). Both already
  existed; what was missing was proof, so `access.test.ts` (15 tests, real Postgres) now covers
  `{ owner }` on list/view/create, function rules, role lists and the provider's `roles()`. One defect
  fixed: an unknown `{ owner }` column was a 500 on the first request, now a startup error. A
  non-owner still gets 403, not 404 (DESIGN). Next: security headers, CORS, CSRF.
- 2026-12-10: Phase 3: security headers, CORS and CSRF done (ADR-040). The owner chose the minimal
  option shapes (DESIGN §5 named `security.cors/csrf/headers` without any): `cors: { origins,
  credentials? }`, `csrf: false | { origins? }`, `headers: false | {...}`; hand-written, no new
  dependency. Headers/CORS/preflight in `onRequest` (covers errors, 404s and passthrough
  responses); CSRF in a global `onTransform` for cookie-based providers, with a `csrf: false` route
  macro. CSP skips the docs path. Deviation: `SameSite=Lax` (DESIGN §16) is the provider's to set.
  Next: rate limiting (memory store) and `trustProxy`.
- 2026-12-11: Phase 3: rate limiting and `trustProxy` done (ADR-041). Owner chose on by default
  (300/min per IP) and `trustProxy: boolean | number`. A route's `rateLimit` replaces the default for
  that route; `429 RATE_LIMITED` with `Retry-After`/`RateLimit-*`; `X-Forwarded-For` counted from the
  right and ignored unless `trustProxy` is set. Memory store behind a `hit()` seam: the Cache
  contract has no atomic increment, so Phase 4's Redis store needs a decision. Cost ~1-3 µs in
  process, not re-measured with `wrk`. 404s are not counted. Next: `crypto` (hash/verify,
  encrypt/decrypt with key rotation; finish `encrypted()`).
- 2026-12-11: Phase 3: `temenos/crypto` done (ADR-042). Owner chose the subpath and env-only keys
  (`ENCRYPTION_KEY`, `ENCRYPTION_KEYS_PREVIOUS`). Stored values are `v2:<key id>:...` so rotation needs
  no trial decryption; `v1` still reads; `reencrypt()` finishes a rotation. `encrypted()` lost its
  provisional `key` option; `security.encryptionKey` from DESIGN §5 was dropped (a column has no app).
  Also fixed a defect from the rate-limit commit: its type test threw under `bun test` (ADR-042).
  Next: `verifyWebhook` guard (raw body signature + replay window, provider presets).
- 2026-12-11: Phase 3: `verifyWebhook` done (ADR-043). Owner chose a `webhook` route option + export, and
  the presets stripe/github/razorpay/standard; each scheme checked against current docs (and stripe-node
  source). Raw bytes through the macro's `parse` hook, fail-closed `transform` for requests with no
  body or content type; order signature → timestamp → replay; a failed delivery is released so the
  provider's retry passes. **Found, not fixed:** route-level `public: true` + `body`/`params` types the
  handler's `body` as `never` (a pre-existing typing defect, see ADR-043); webhooks avoid it via a
  `public: true` module. Next: body size limit and request timeout (the last Phase 3 task), then the
  Phase 3 exit review.
- 2026-12-11: Phase 3: body size limit done (ADR-044); the request timeout was already done in Phase 1.
  Owner chose `createApp({ bodyLimit })` + a `bodyLimit` route option, 1 MB. From `Content-Length`,
  before the body is read; chunked bodies are not counted (only Bun's 128 MB cap), recorded as open.
  **Every Phase 3 task is now checked** except one owner request: fix the route-level `public` +
  `body`/`params` typing defect found during `verifyWebhook` (ADR-043), done next, then the Phase 3
  exit review.
- 2026-12-11: Fixed the route-level `public` typing defect (ADR-045, owner request): the macro's
  `user: undefined` intersected with the module's `user: AuthUser` and Elysia's context collapsed to
  `never`. The macro now resolves `user: never`, so `body`, `params` and `query` keep their types;
  `user.id` is still a compile error. The `webhook` option got the same, so it no longer needs a public
  module. Every Phase 3 task is done: next is the Phase 3 exit review.
- 2026-12-11: Phase 3 exit review: all seven criteria met, each proven by running its own test —
  401 without login (`routes.test.ts`, `resource.test.ts`), 403 wrong role (macro and `resource()`),
  403 non-owner (`access.test.ts`, real Postgres), CSRF blocks a cross-origin cookie POST
  (`security.test.ts`), 429 on rate limit (`rate-limit.test.ts`), 401 on a forged and on a replayed
  webhook for all four presets (`webhook.test.ts`), encrypted column round-trips (`columns.test.ts`,
  plus rotation). Gates: typecheck, lint 0 errors, 736 pass / 0 fail, test:types, build 4/4,
  `pack:smoke --lib-check`; the Better Auth and JWT plugins (17 tests) run against the real libraries.
  No ADR is left `proposed`. **Carried forward (all recorded in their ADRs):** chunked bodies have no
  size cap but Bun's 128 MB (ADR-044); rate-limit and webhook-replay memory is per process, and the
  Cache contract has no atomic increment, so Phase 4's Redis store needs a decision (ADR-041, 043);
  paths with no route (404) are not rate limited; a hand-made `Request` needs `Content-Length` to meet
  the body limit and an app making over 300 calls a minute in a test needs `rateLimit: false`;
  `afterResponse` release of a webhook delivery can race a retry arriving within microseconds
  (thrown errors are released before the response); Stripe's hex encoding comes from docs examples,
  not source; per-route `user` is typed `never`, not `undefined` (ADR-045). **Waiting for the owner
  to confirm closing Phase 3** (then Phase 4: Background & services).
- 2026-12-11: **Phase 3 closed (owner confirmed). Current phase: 4.** First task: `event`, `emit`,
  `on`; outbox + delivery after commit.
- 2026-12-11: Phase 4: `event`/`emit`/`on` with a transactional outbox done (ADR-046). The owner chose
  production-level durability over the in-memory option. Next task: Queue contract and
  `@temenos/pg-boss`. The Cache contract still needs an atomic `increment(key, ttl)` for the Redis
  rate-limit store: decide it in the Cache task.
- 2026-12-11: Phase 4: Queue contract, `job`/`queue`, `@temenos/pg-boss` done (ADR-047). Next task:
  `cron` with a Postgres advisory lock.
- 2026-12-11: Phase 4: `cron` done (ADR-048). Next task: Mail contract, `@temenos/resend`, React Email templates.
- 2026-12-11: Phase 4: mail done (ADR-049). Next task: SMS contract, `@temenos/msg91`, `sms.queue`.
- 2026-12-11: Phase 4: SMS done (ADR-050). Next task: Storage contract, local provider, `@temenos/s3`.
- 2026-12-11: Phase 4: storage (contract, local, S3, upload checks, presignUpload) done (ADR-051). The `files` table, orphan cleanup, EXIF stripping and scan hook are split into the next task.
- 2026-12-11: Phase 4: files table, pii encryption, orphan cleanup, EXIF stripping, scan hook done (ADR-052). Next task: Cache contract, memory provider, `@temenos/redis`.
- 2026-12-11: Phase 4: Cache (`increment`, `wrap`, memory provider), `@temenos/redis`, shared rate limit and webhook replay done (ADR-053). Next task: Contract test suites (`temenos/testing/contracts`).
- 2026-12-11: Phase 4: contract test suites done (ADR-054). Next task: `@temenos/bullmq`, `@temenos/sentry`.
- 2026-12-11: Phase 4: `@temenos/bullmq` and `@temenos/sentry` done (ADR-055). All Phase 4 tasks are checked. Next: the Phase 4 exit review.
- 2026-12-11: Phase 4 exit review. Event dropped on rollback (`events.test.ts`, `outbox.test.ts`); job retried
  (pg-boss, BullMQ and in-memory tests, and the queue contract); cron runs once across two instances
  (`cron.test.ts`, pg-boss two-instance test); mail/SMS/storage pass their contract suites (fakes, Resend, MSG91,
  local, S3); Redis on/off with no app code change (`plugins/redis/test/on-off.test.ts`: the same module with no
  cache plugin, with Redis, and with Redis optional and unreachable). Carried forward: Redis locks and pub/sub are
  not built (Postgres advisory locks and in-process events stay); chunked bodies have no size cap beyond Bun's;
  404s are not rate limited; S3, Resend, MSG91 and Sentry are tested against fakes, not the live services.
  **Phase 4 closed (owner confirmed). Current phase: 5.** First task: `/health`, `/ready`, `/metrics`.
- 2026-12-11: Phase 5: `/health`, `/ready`, `/metrics` done (ADR-056). Next task: Redaction finalized.
- 2026-12-11: Phase 5: redaction finalized (ADR-057). Next task: Idempotency keys (via cache contract).
- 2026-12-11: Phase 5: idempotency keys done (ADR-058). Next task: `http` client + `circuitBreaker`.
- 2026-12-11: Phase 5: `http` client and `circuitBreaker` done (ADR-059). Next task: Graceful shutdown verified under load.
- 2026-12-11: Phase 5: graceful shutdown verified under load (ADR-060). Next task: Benchmarks vs plain Elysia in `design/BENCHMARKS.md`.
- 2026-12-12: Phase 5: benchmarks of the full app added (ADR-060 is shutdown; no new ADR needed). All Phase 5 tasks are checked. Next task: Phase 5 exit review (production checklist on a fixture app).
- 2026-12-12: Phase 5 exit review (production checklist): 12 of 13 met, evidence below; `tmn build --binary` waits for the CLI (Phase 6). Awaiting the owner's decision to close Phase 5.
  - Secrets/PII not in logs, 500 without stack in production, headers + CORS, CSRF, idempotency, forged and replayed webhooks, renamed executable refused, private files: `test/production-checklist.test.ts` (one fixture app, NODE_ENV=production, log capture).
  - Rate limit across two instances: `plugins/redis/test/redis.test.ts`. Cron once with two instances: `test/cron.test.ts`. Graceful shutdown in flight: `test/shutdown-load.test.ts`. `/ready` 503 with Postgres down: `plugins/drizzle/test/ready.test.ts`.
- 2026-12-12: Phase 5 closed by the owner. Next task: CLI skeleton (Bun), reads `temenos.config.ts`, `--json` and non-interactive flags.
- 2026-12-12: Phase 6: CLI skeleton done (ADR-061). Next task: `tmn new` (prompts + flags), templates, first-run output.
- 2026-12-12: Phase 6: `tmn new` done (ADR-062). Next task: `tmn gen module|resource|job|event|error|guard` with AST-safe `app.ts` edits.
- 2026-12-12: Phase 6: `tmn gen` done (ADR-063). Next task: `tmn add/remove <plugin>` with preview.
- 2026-12-12: Phase 6: `tmn add/remove` done (ADR-064). Next task: `tmn dev|build [--binary]|start|test`.
- 2026-12-12: Phase 6: `tmn dev|build|start|test` done (ADR-065); the Phase 5 binary-build checklist item is now met. Next task: `tmn routes`, `tmn doctor`, `tmn graph`, `tmn openapi`.
- 2026-12-12: Phase 6: `tmn routes|doctor|graph|openapi` done (ADR-066). Next task: `tmn db generate|migrate|seed|studio` (verify the drizzle-kit API first).
- 2026-12-12: Phase 6: `tmn db generate|migrate|seed|studio` done (ADR-067); `doctor` now checks migrations. Next task: `tmn eject <module>`, `tmn eject templates`.
- 2026-12-12: Phase 6: `tmn eject <module>|templates` done (ADR-068). Next task: `tmn new plugin`, `tmn plugin check`; plugin-contributed commands.
- 2026-12-12: Phase 6: `tmn new plugin`, `tmn plugin check` and plugin-contributed commands done (ADR-069). Next task: `tmn upgrade [--codemods]`.
- 2026-12-12: Phase 6: `tmn upgrade [--codemods]` done (ADR-070). All Phase 6 tasks are ticked: `/next` runs the phase exit check.
- 2026-12-12: Phase 6 exit review. New `test/phase6-exit.test.ts` runs the whole criterion on real Postgres in a temp folder, with no hand-edited file: `new --yes` → `gen module` → `gen resource` → `add jwt` → `db generate` → `db migrate` → type-check → the app's own `bun test` → `doctor` → `build --binary` → run the binary (`/health` 200, `/ready` 200, `/books` 401, clean SIGTERM exit). **It found a real defect** (ADR-071): any app with a plugin crashed as a compiled binary, because `version.ts` read `package.json` at run time; fixed with a static JSON import. Gates: typecheck, lint 0 errors, 1252 pass / 0 fail, test:types, build, `pack:smoke --lib-check`. Carried forward: `tmn ai` and the kit are Phase 7; the `wrk` socket re-run of the benchmarks is still open. **Waiting for the owner to confirm closing Phase 6** (then Phase 7: AI kit).
- 2026-12-12: **Phase 6 closed (owner confirmed). Current phase: 7.** First task: `packages/temenos/ai/` AGENTS.md template and skills, starting from `assets/ai-kit/`.
- 2026-12-12: Phase 7: AI kit templates and skills done (ADR-072). `AGENTS.app.md` was already current; the five skills had drifted (wrong `tmn new` flags, a contract-suite name that does not exist, an upgrade flow `tmn upgrade` lacks) and were corrected. `test/ai-kit.test.ts` now fails when the kit names a command, flag, package, import path or contract suite the release lacks. `tmn ai` and `tmn mcp` are named by the kit before they exist (allow-listed). Next task: `llms.txt` / `llms-full.txt` generated from the docs at build time.
- 2026-12-12: Phase 7: `llms.txt` / `llms-full.txt` done (ADR-073). Next task: `tmn ai install|update`; `tmn new` installs the kit (`--no-ai` to skip); `.claude/skills` mirror; `CLAUDE.md` = `@AGENTS.md`.
- 2026-12-12: Phase 7: `tmn ai install|update`, the kit in `tmn new` (`--no-ai`), the `.claude/skills` link and `CLAUDE.md` done (ADR-074). Next task: `tmn mcp` (verify the current MCP SDK first).
- 2026-12-12: Phase 7: `tmn mcp` done (ADR-075). Next task: plugins can ship a `skills/` folder, installed by `tmn add`.
- 2026-12-12: Phase 7: plugin-shipped skills done (ADR-076). Next task: the agent evaluation (two different agents build the eval app from a description using only the kit), then the Phase 7 exit review.
- 2026-12-12: Phase 7: agent evaluation harness built (ADR-077), **task left unchecked**: the two agent runs need the owner (no agent CLI on this machine). `bun scripts/eval.ts prepare|check|clean`, prompt with API contract and acceptance tests in `packages/temenos/ai/eval/`, results to record in `design/AI-EVAL.md`. A dry run building the app from the kit found and fixed two framework defects (generated apps lacked `@elysiajs/eden`; jobs and listeners did not join a rollback test's transaction) and three kit gaps (full `AuthUser` in `t.as`, create the test app in the test body, stop apps after each test); the harness passes 16/16 on that solution. Next: the owner runs the two agents, then `/next` records the results and runs the Phase 7 exit review.
- 2026-12-12: Phase 7: agent evaluation Run 1 (Claude Code, run by the owner): **16/16**, no kit change needed (design/AI-EVAL.md). Task stays unchecked until a second, different agent has run, or the owner decides one run is enough.
- 2026-12-12: **Phase 7 closed (owner's decision, on one agent run).** Current phase: 8. Carried forward: the second agent evaluation (so "works with any agent" is unproven beyond Claude Code); official `@temenos/*` plugins ship no skills; `tmn ai update` does not remove skills of a package taken out by hand; `tmn doctor` does not flag an out-of-date kit; `db_migrate` over MCP has no non-local guard; the `wrk` benchmark re-run. First task: the docs site per the `temenos-docs` skill.
- 2026-12-14: `tmn new` writes a `Dockerfile` and `.dockerignore` (ADR-091, AUDIT O3); `bun run docker:smoke` builds and runs one in CI. Deployment guide has a Docker section.
- 2026-12-14: Added the Microservices (1.x) section (M0–M7 from `design/MICROSERVICES.md`) and ADR-092 (proposed). Blocked until 1.0 is published and the owner answers the four §19 decisions. Next task is unchanged: `0.1.0` on `next`.
- 2026-12-14: Ran the seven M0 spikes early, as research only (owner asked); no framework code changed. Every [VERIFY] answered: `design/MICROSERVICES-M0.md`, ADR-097 to ADR-103 (proposed). M1 still waits for 1.0 and the §19 decisions. Side finding for 0.3.0: `ErrorBody` is not exported, so declaration emit fails for exported routes that use `errors` (ADR-097).
- 2026-12-14: `wrk` re-run of the full app done (design/BENCHMARKS.md, 2026-12-14): the full app costs about 14 µs over plain Elysia on an empty GET over a socket, over the < 10 µs budget; `info` request logs add about 4 µs more. Low-risk fixes gave +14 % GET and +18 % POST; the Redis and memcached plugins no longer leave a timer per command. Larger changes (route-time hooks, buffered log writes, JWT verify cache) are proposals for the owner.
- 2026-12-14: Devtools capability report (`design/DEVTOOLS.md`): env introspection partial, top-level commands and `tmn dev` hooks missing, no restart. ADR-093 (`describeEnv`) and ADR-094 (project tools), accepted for 0.2.0, before the 1.0 freeze. Added the Devtools section (D0–D2).
- 2026-12-14: Devtools D0 and D1 done: `describeEnv`, project `tools` with `defineTool` and `tmn dev` restart (ADR-093/094) in `temenos`; `@temenosjs/devtools` v0.1 (`tmn env`, `.env.local` writer, dashboard, safeguards). Every safeguard in DEVTOOLS.md §5.4 has a test; `plugins/devtools/test/dev-e2e.test.ts` edits a value through the dashboard of a real `tmn dev` and sees the restarted app serve it; a `tmn build` bundle has no devtools code. Found and fixed on the way: `tmn` passed the dotenv values it loaded itself to the app as shell variables, so a restarted app kept old values. Next: D2 release.
- 2026-12-14: AI kit evaluation Runs 2 and 3 (design/AI-EVAL.md): Claude Sonnet and Haiku, cold, only the eval folder, 16/16 each. Their reports gave 15 gaps, each checked against the code and fixed in the kit (AGENTS.md, new-app/feature/debug/upgrade skills, MCP tool descriptions, testing/jobs/lists/common-schemas/tutorial guides), plus the 0.2.0 behaviour changes (`resource()` PATCH needs `version`; a failed plugin start exits 1). `add_plugin`'s MCP description now lists the plugins from the registry (it had drifted to 15 of 28 and lacked devtools). A run with another vendor's agent stays open.
- 2026-12-14: API review for 1.0 (design/API-REVIEW.md, ADR-095, ADR-096): API Extractor reports of all 41 published entry points in `api/`, `bun run api:check` in CI. Verdicts: almost everything kept; 12 leaked plugin helpers removed, mongodb `database` → `mongoDatabase`, `WebhookGuard` narrowed, 8 type additions, `Duration` widening, `Flags`/`Realtime` contracts experimental. Those land in 0.3.0 after 0.2.0 is published. Next: 0.2.0 release, then the 0.3.0 API PR.
- 2026-12-14: Real-user end-to-end check, `bun run e2e` (scripts/e2e.sh), a CI job and a release.yml step before publish. It packs every package, writes an app with the packed `tmn new` (Postgres, JWT, Redis), installs it from the tarballs and checks it over a real port as a bundle (`NODE_ENV` production and development), `bun run start`, `bun run dev`, the compiled binary alone in an empty folder, the generated Docker image, and two instances behind a round-robin proxy sharing Postgres and Redis (one rate-limit budget, one Idempotency-Key also under a race, one cache, one cron run per occurrence). With the PR 12 fixes reverted it fails 13 checks (params 500, stacks and `/docs` in production). Found: the cron lock is held 5 s past each occurrence (clock skew), so a cron more frequent than that runs about every 6 s.
- 2026-12-16: Microservices M1, runtime half (ADR-105): `temenos/workspace` (`defineWorkspace`), `temenos/services` (`service<App>()`, `callerService()`), `createApp({ service: { name } })`, `routes(prefix, { internal: true })`, HS256 service tokens with one shared `SERVICE_SECRET`, request id + trace + acting user propagated. Two-service fixture system (`test/fixtures/library-system`, `test/microservices.test.ts`) covers the M1 exit list over real ports: typed call, typed error, timeout, open circuit, bulkhead, a call refused without a token, acting user and caller seen by the callee. Next: the CLI half (`tmn new system`, `tmn gen service`, `tmn dev --all`, `tmn doctor --system`).
- 2026-12-16: Microservices M1, CLI half (ADR-106): `tmn new system`, `tmn gen service` (the `tmn new` questions, `@<system>/<name>` exporting its source, named service, port in the workspace), `tmn dev --all` (one prefixed log, `--grep`, every `<NAME>_URL` and `SERVICE_SECRET` passed), `tmn doctor --system` (static boundary checks, unknown `service()` names, internal routes inventory). `test/cli-system.test.ts` generates a system with two services, runs them with `tmn dev --all` and calls one through the other. **M1 is done.** Next: M2 (broker, outbox, inbox).
- 2026-12-16: Better Auth's routes in `/docs`: new `definePlugin({ openapi })` hook (ADR-107, additive), `@temenosjs/better-auth` lists Better Auth's own OpenAPI document under the `Auth` tag when its `openAPI()` plugin is on; `tmn new --auth better-auth` turns it on.
- 2026-12-16: Microservices M2 finished (ADR-112): ordering keys, `event(…, { version, ordered: true | '<field>' })`. Consumers get one message per key at a time (memory and Postgres per key, NATS per partition of 64 key buckets, `orderedPartitions` 8); a message that could not be published holds back the later ones of its key. `/metrics` adds `temenos_outbox_pending`/`_lag_seconds` (drizzle `OutboxStore.backlog`) and `temenos_consumer_pending`/`_lag_seconds{topic}` (`Broker.backlog`). Next: M3 (contracts and commands).
- 2026-12-16: Microservices M3 (ADR-113): `command(name, schema, { owner, version })`, `send`, `handle` (one handler, in the owner: checked at start and by `tmn doctor --system`); versioned listeners keyed by topic; `event(…, { version: 2, alsoAs: { event: V1, map } })` publishes both versions; `tmn contracts check|update|graph` against `packages/contracts/contracts.json`. Fixtures: `test/commands.test.ts` (v1 → v2 migration with a v1 and a v2 consumer), `test/cli-contracts.test.ts` (a breaking change fails check). **M3 is done.** Next: M4 (sagas and read models).
- 2026-12-16: Microservices M4, sagas (ADR-114): `defineSaga(name, { input, timeout }).step(name, { run, undo, waitFor, failOn, retries })`, typed results, each step in a transaction with the saga's progress, lease + version per run so another instance resumes after a crash, replies matched by the step's request id (`saga:<id>:<step>`) or `match`; `sagaTable()` in `@temenosjs/drizzle` (pg, MySQL, SQLite), `memorySagaStore()`, `sagaStoreContract`; `tmn sagas list|show|retry`. Fixtures: `test/sagas.test.ts` (failure, timeout, failOn, crash resume), drizzle `test/sagas.test.ts` (store contract per dialect, a failed try's writes rolled back). Next: read models and `tmn replay`.
- 2026-12-16: Microservices M4, read models (ADR-115): `readModel(name, { reset }).from(Event, handler)`, optional `BrokerProvider.replay` (memory, Postgres, NATS ordered consumer), `tmn replay [<name>] [--since 2d] [--keep] --yes`. Fixtures: `test/read-models.test.ts` (copy kept across services, rebuilt by replay in event order), `test/cli-replay.test.ts`, broker contract replay test. **M4 is done.** Next: M5 (security and observability).
- 2026-12-16: Microservices M5 (ADR-116): `jwt({ privateKey })` signs with a key pair and serves `/.well-known/jwks.json` (other services: `jwt({ jwks })`); messages carry the acting user signed (`temenos-user`, `SERVICE_SECRET`); `tmn contracts permissions` writes NATS users that may publish only what each service emits (checked against a real nats-server); `encrypt: true` contract fields encrypted with `MESSAGE_ENCRYPTION_KEY`, `pii`/`secret`/`encrypt` fields redacted in logs and `tmn dlq`; a two-service OpenTelemetry test proves one trace. **M5 is done.** Next: M6 (gateway and testing).
- 2026-12-16: Microservices M6 (ADR-117): `testSystem({ catalog, loans, … })` runs a system in one process (service clients reach the in-process services by name, real tokens, shared memory broker, millisecond retries); `system.faults` down/slow/failing/brokerDown/duplicate/outOfOrder; `fakeService<App>(name)` typed fakes; `runSaga` with step faults; `@temenosjs/gateway` (prefix routing through `forwarder`, auth once at the edge with edge-marked service tokens that internal routes refuse, rate limits, merged `/docs`) and `SystemApp`/`SystemClient` types. Route lookups now match `.all()` routes. **M6 is done.** Next: M7 (deployment, extraction, docs).
- 2026-12-16: Microservices M7 (ADR-118): `tmn build --all`; `tmn gen infra --target compose` (migration jobs, `/ready` probes, one Dockerfile from the workspace root, a database per service, secrets as references); `tmn extract <module>` with boundary checks and an `EXTRACTED.md` data plan; guide sections "Moving a module into its own service" and "Deploying the system"; AI kit skill `temenos-microservices`. Checked end to end with the packed CLI: monolith → extract → compose stack healthy with real reads and writes. Left: the 1.x minor release (owner's go-ahead).
- 2026-12-17: New plugins (owner: "add the most useful new plugins"): `ai.generate`/`ai.stream` with the `Ai` contract, `@temenosjs/anthropic` and `@temenosjs/openai`, `fakeAi` (ADR-119); the app's own `metrics.counter/gauge/histogram` on `/metrics` (ADR-120). The suggested Redis rate limiter and Prometheus metrics already existed (ADR-053, ADR-056).
- 2026-12-17: `tmn gen infra --target k8s` (ADR-129): a kustomize base per service (probes, autoscaler, disruption budget, hardened pods, migration Job), an overlay that is the user's, Secrets by reference, `build.sh` and `deploy.sh` (migrations before the rollout), also for a single app; a "Deploy to Kubernetes" guide. Successful probe calls are logged at `debug`.
- 2026-12-17: Production hardening (ADR-130): listeners and jobs run in their tenant (outbox `tenant_id`, `$temenosTenant` in job data), `service.maxMessageSize`, `NAME_FILE` secrets, `/ready` and `/metrics` within 2 s when a dependency hangs, status of returned responses in logs and metrics, Grafana dashboard + Prometheus alerts + k6 script in `temenos/ops/`, guide "Load and chaos testing".
- 2026-12-18: Database and queue figures (ADR-132): `/metrics` shows the pool (where the driver counts it), how long transactions wait for a connection (every driver), database timeouts and each job queue's depth and runs; a statement or connection timeout answers `503 DATABASE_TIMEOUT`; new apps get pool and statement-timeout limits in `db.ts`; six new alerts and two dashboard rows; the alert rules also ship as a Kubernetes `PrometheusRule`.
- 2026-12-18: Kubernetes, round two (ADR-133): `tmn gen infra --target helm` (a chart whose templates are the same for every app, `values.yaml` per system, `values.production.yaml` the user's, migrations as a `pre-install,pre-upgrade` hook); NetworkPolicies (a kustomize component on in new overlays, on in the chart) and a Prometheus operator component (`ServiceMonitor` + the shipped alerts as a `PrometheusRule`). Fixed: the SQLite migration init container had no `DATABASE_URL`. Checked on real kind clusters: both deploy scripts, a Helm upgrade under load with no failed request, a failing migration that stops the release, policies enforced on Calico.
- 2026-12-18: CI job `k8s` (ADR-133 amendment): `bun run k8s:smoke` deploys the k8s and Helm output of a packed three-service system on kind with the generated scripts and checks rollouts, readiness, migrations, NetworkPolicies, `/metrics`, a Helm upgrade under traffic and a failed migration.
- 2026-12-18: Request helpers from Pageloom (ADR-134): public `runWithContext(app, [options], fn)` that runs script and test code as work of the app (plugins started, providers, user, tenant); `currentRequest()` with the request id and client address (`trustProxy` aware); `defineEnv` accepts `t.Boolean()` and `t.Number()` from strings. A bare number `Duration` stays seconds.
- 2026-12-19: Pageloom on 1.7.0 (ADR-137): `job(..., { onFailure })` runs once when the last try fails (queue plugins report the try; `t.queue.run(job, { attempt })` in tests); `tmn` commands that load the app get their answer through a file, so `tmn openapi --out` writes a 1 MB document in full; idempotency 409 on `idempotent: false` not reproduced, covered by a test.
- 2026-12-19: Audit items O6/O7 closed for good: `bun run audit` fails CI and release on any advisory, runtime or development, unless `scripts/audit-allowed.json` lists it with a reason (root `overrides` pin `effect` 3.22.6 and `semver` 7.8.6); `bun run test:ci` fails on any skipped test not in `scripts/allowed-skips.json` (the SQLite take-turns test is no longer declared for the one-connection driver).
- 2026-12-21: `@temenosjs/server-timing` (ADR-149, owner asked for Elysia's server-timing plugin as a plugin): a `Server-Timing` header with one entry per request phase and the total; off in production unless enabled; `allow` per request with the user known; `tmn add server-timing`. Own code on Elysia's trace API because upstream's `allow` never removes the header and it lists ~20 internal hooks.
- 2026-12-21: React Email as a plugin (owner: "add react email as plugin", ADR-150): `@temenosjs/react-email`, a development tool: a preview of every `mailTemplate()` in `tmn dev` (desktop, mobile, plain text, HTML, editable props from the schema's `examples`), `tmn mail` and `tmn mail render`; `tmn add react-email` adds React Email 6 (`react-email`, `react`, `react-dom`), JSX in `tsconfig.json` and the tool. New `renderMail(template, props)` in `temenos`, used by `mail.send` and the preview alike.
- 2026-12-21: Rate limits for SaaS (owner: "yes" to API key/tenant limits, sliding windows, login limits, proxy warning; ADR-152): `by: 'apiKey' | 'tenant' | (req) => name`, `max` as a function (plan budgets), lists of limits checked in order, `algorithm: 'sliding'` (optional `Cache.count`, `cache.count`; Redis and Memcached implement it), Better Auth login/sign-up/reset routes limited per address and per account, `TRUST_PROXY`, a production warning and a `tmn doctor` check for an untrusted proxy, `TRUST_PROXY=1` on the edge in k8s/helm output. Then (owner: "a final product for rate limiting"): `always` app limits, `404`s counted, `{ concurrent }` caps, `cost`, `rateLimitFallback` (default memory), refusal metrics, gateway lists.
- 2026-12-22: Pageloom's 1.12.0 report (ADR-155): `queue.add` on `@temenosjs/bullmq` fails after `timeout` instead of hanging while Redis is away, a commit waits at most a second for its jobs, delivered outbox rows are deleted after `createApp({ outbox: { keep } })` (7 days) in every database plugin.
- 2026-12-22: Subscriptions (ADR-156): `definePlans`, `subscriptions.start/get/change/cancel/uncancel/manage`, `SubscriptionChanged`/`SubscriptionPaid`/`SubscriptionPaymentFailed` on `@temenosjs/stripe` (Billing) and `@temenosjs/razorpay` (Subscriptions); both providers in one app with `provider`, and `tmn add` wires the second at its own webhook address; guide "Subscriptions". Left: a run against real test accounts (needs the owner's keys).
- 2026-12-22: Job dashboard (owner: "do all if it makes it easier for user" and "also update the docs and guide users"; ADR-160): `@temenosjs/jobs-dashboard` at `/admin/jobs` (jobs by state, retry, cancel, crons with run now, failed outbox events and broker messages), closed until `allow` or `password`; `background` in core for own admin pages; optional `QueueProvider.inspect` and `OutboxStore.deadLetters` in the official plugins; BullMQ crons are retried and trimmed. Tested on Postgres, Redis and memory, and in Chromium. Guide: docs/guides/jobs-dashboard.md. Follow-ups: sagas on the page, pausing crons, `tmn jobs`.
- 2026-12-22: Outgoing webhooks (owner: "do all if it makes it easier for user", ADR-157): `@temenosjs/webhooks` with `webhooks({ store, events })`, `webhookEvent()`, `webhookRoutes()`, `webhookEndpoints`/`webhookDeliveries` and Drizzle stores for Postgres, MySQL and SQLite; Standard Webhooks signing, retries over three days, delivery log, secret rotation, internal addresses refused; `tmn add webhooks`; new public `currentEvent()`; guide `outgoing-webhooks`.
- 2026-12-22: Notifications (owner: "do all if it makes it easier for user", ADR-159): `defineNotification`, `notifications()`, `notify()` by in-app, email, SMS and push, following each person's settings; routes for a bell icon, live stream, settings page and devices; `notificationTables()` for Postgres, MySQL and SQLite; the `Push` contract with `@temenosjs/web-push` (browsers) and `@temenosjs/fcm` (iOS, Android, browsers); `t.push.sent` in tests; a guide.
- 2026-12-22: Audit log (owner: "do all if it makes it easier for user", ADR-158): `auditTable()` for Postgres, MySQL and SQLite, `audit.record/list/deleteBefore` in `temenos`, `insertAudited`/`updateAudited`/`deleteAudited` and `resource({ audit: true })` in `@temenosjs/drizzle`; entries share the change's transaction, hidden and encrypted values are never stored, reads are per tenant. `auditStoreContract` runs on all three databases; guide `audit-log.md`.
- 2026-12-22: Hosted feature flags (owner: "do all", ADR-161): `@temenosjs/posthog` and `@temenosjs/launchdarkly` provide `Flags`; `tmn add posthog|launchdarkly`; no key means `FLAG_` variables; last known value or the default during an outage; `evaluate` gets the declared default, `envFlags` exported, `flagsContract`, `Flags` stable. Guide: "Change flags from a dashboard".
- 2026-12-22: User dashboard (owner request, ADR-162): `betterAuth(auth, { dashboard: true })` serves `/admin/users`, built from the app's Better Auth config (fields, sign-in methods, roles, organizations), with `allow`, `userData` tabs and light and dark themes; the page is React with shadcn/ui and TanStack Table, built from `tools/user-dashboard`; `tmn better-auth admin <email> [--create]` makes the first administrator; guide "User dashboard".
- 2026-12-22: Job dashboard in the look of the user dashboard (owner: "for jobs have a better ui"; ADR-163): React page built from `tools/jobs-dashboard` with the components of `tools/user-dashboard`; overview, lists with search, filter, columns and bulk actions, board, crons in words, a page for each job, quick actions, pause, light, dark and phone; BullMQ keeps cron runs started by hand. Checked in Chromium on Postgres, Redis and memory.
- 2026-12-22: Job dashboard, second round (owner: "do all", "design a better ui", ADR-164): the last day of finished and failed jobs (`background.history`, optional `JobInspector.history` in pg-boss, BullMQ and memory, contract test), an overview built around what needs fixing (failures by cause, retry a whole group, a line per job), a board that fits 1280 px with readable errors, messages at the bottom right in both dashboards. Checked in Chromium on Postgres, Redis and memory.
- 2026-12-22: Sign-in pages of the user dashboard redesigned (owner: "also better auth panels auth pages and add improvements if needed"; ADR-165): passkeys, forgotten and new password, codes by mail, trusted devices, provider logos; the reset mail's link works; the page Authentication shows usage and settings.
- 2026-12-22: Audit log everywhere (owner: "do it and release after done"; ADR-166, ADR-167): an `audit` option on `@temenosjs/prisma`, `@temenosjs/kysely` and `@temenosjs/mongodb` (`auditStoreContract` on real Postgres and MongoDB), `actorId` in `audit.record()`, values with `toJSON` (Decimal, ObjectId) stored and logged as text; the Better Auth user dashboard records what administrators do, signing in as a user included, in one transaction with the change and without personal data.
- 2026-12-23: Better Auth with Prisma and MongoDB (owner: "does temenos better-auth not work with prisma and mongodb adapters? if yes add its docs"): it works; guide `better-auth-databases.md` with tested snippets on real Postgres and MongoDB (login, `transaction()`, user dashboard, audit log). Fixed on the way: calls with `{ session: undefined }` did not join `transaction()` in `@temenosjs/mongodb`, and the user dashboard could not search by a MongoDB id.
- 2026-12-23: `tmn add better-auth` on Prisma and MongoDB (owner: "yes"; ADR-180): writes `auth.ts` with the right adapter and adds the models to `schema.prisma`; tested by growing an app on each and signing up.
- 2026-12-23: Detailed guides for the other auth plugins (owner: "in auth other than better auth add detailed use for other three plugins"): `jwt.md` (login with refresh tokens, Auth0/Clerk/Supabase, key pairs), `oauth.md` (credentials, members table, linking accounts, split frontend, GitLab) and `api-keys.md` (self-service keys, scopes, tenants, per-key budget), each from tested snippets; fuller plugin READMEs with option tables; `auth.md` is the overview that says which plugin to use. `@temenosjs/oauth` now logs why a sign-in failed.
- 2026-12-23: Env editor in the look of the dashboards (owner: "also update the environment view ui"; ADR-168): React page built from `tools/env-editor`; what needs fixing first, rules from the schema, several changes saved at once, undo, search, lists, light, dark and phone. Checked in Chromium.
- 2026-12-23: Five more email providers (owner: "add few more mail plugins like twilio sendGrid"; ADR-169): `@temenosjs/sendgrid`, `@temenosjs/ses`, `@temenosjs/postmark`, `@temenosjs/mailgun`, `@temenosjs/brevo`, in `tmn add` and `tmn new --mail`; the email guide has a table and setup steps for each. Not run against real accounts.
- 2026-12-23: Connecting a site (owner: "make integration with tanstack start, next js, astro any other kits easier"; ADR-181): `temenos/frontend` (`apiClient`, `apiProxy`, `unwrap`, `ApiError`), `tmn client <folder>` for Next.js, TanStack Start, Astro, SvelteKit, Nuxt, React Router, SolidStart and Vite, types kept current by `tmn dev` and checked by `tmn client --check`; the CSRF check accepts the site named by `X-Forwarded-Host`; guide "Connect a site". Checked in a new app of each kit, development and production. Left: a hosted platform and an edge runtime.
- 2026-12-23: Plugin pages (owner: "make sure all the plugins have proper explanation of using them"): the READMEs of 44 plugins, which are the pages under Reference, Plugins, now have the same sections (install, set it up, usage, options, environment variables, when it fails, testing). `docs/snippets/plugin-pages/readme.test.ts` keeps their code equal to tested files and their option tables equal to the schemas. Found and fixed on the way: `transaction()` three deep, or in a rollback test, hung on Prisma, Kysely and MongoDB.
- 2026-12-23: Five more payment providers (owner: "also add more payment plugins"; ADR-170): `@temenosjs/paypal`, `@temenosjs/paddle` (with subscriptions and its checkout page), `@temenosjs/mollie`, `@temenosjs/cashfree`, `@temenosjs/paystack`; `verifyWebhook` presets for four of them; `customerPhone`; a section per provider in the payments guide. Left: a run against real test accounts.
- 2026-12-23: Mongoose and TypeORM (owner: "add the data plugins also"; ADR-182): `@temenosjs/mongoose` and `@temenosjs/typeorm` with transactions that models and repositories join by themselves, outbox, files, audit log, cron lock and rollback tests; `tmn add` for both; one test suite for ORM plugins on Postgres (`packages/temenos/test/helpers/orm-suite.ts`). Next: MikroORM, Sequelize, DynamoDB.
- 2026-12-23: MikroORM, Sequelize and DynamoDB (owner: "add the data plugins also"; ADR-183): `@temenosjs/mikro-orm` (`orm.em` is the request's), `@temenosjs/sequelize`, `@temenosjs/dynamodb` (writes sent together at the end of `transaction()`; no rollback tests); `tmn add` for all three. Left: DynamoDB on real AWS.
- 2026-12-23: Protection from updates of the packages behind the plugins (owner: "yes"; ADR-190): MongoDB driver 8 passes; every range stops at a tested major (`scripts/upstream.test.ts`) and `tmn doctor` warns about a version outside it; `upstream.yml` tries the newest version of each package weekly and keeps one GitHub issue.
- 2026-12-23: Production gaps (owner: "do what is best and if it solved the problems then do it", from a list of common production problems; ADR-191): slow queries and N+1 in the log and on `/metrics` for every database plugin (`queryStarted()`, `logger.queries`), a blocked event loop with the request or job behind it (`logger.blockedMs`), `/heap` and `/heap/snapshot` behind a token (`ops.heap`), one computation per missing key in `cache.wrap()`; two alerts, four dashboard panels, and the guide "Production checklist" with indexes, backups and rolling back. Left out: a worker thread helper.
- 2026-12-23: Public benchmarks (owner: "can we add bench marks to temenos"; ADR-194): `bun run bench` (`tools/benchmarks`) loads the same API on plain Bun, plain Elysia and Temenos; the guide "Benchmarks" is written from its results; the FAQ no longer quotes the old 5 µs.
- 2026-12-23: Prisma 8 (recommended by Claude, owner: "do what is best"; ADR-192): `@temenosjs/prisma` takes a client of 8 or 7; `@temenosjs/better-auth/prisma` is an adapter for Better Auth, which has none for 8; `tmn add prisma` writes 8, and `tmn db` and `tmn add better-auth` work on both; guides, README and AI kit show 8 with a section on 7. Left: drop the adapter when Better Auth has its own.
- 2026-12-23: The framework is called Temenos JS (owner request; ADR-193): docs site and wordmark, READMEs, TSDoc, `llms.txt`, AI kit and CLI messages; packages, commands, imports, alert and header names stay. A test keeps the prose that way.
- 2026-12-23: Security review of what a production app is exposed to (owner: "lets use fable to see if there are any vulnerabilities in temenos", then "Fix all four, then release"; ADR-195): the site proxy and client send the visitor's address only when the site knows it (`trustProxy`, `TRUST_PROXY` on the site, `proxy(request, { address })`); rate limits count IPv6 by `/64`; GitHub and Razorpay webhooks are remembered by signature; `HEAP_TOKEN` is 32 characters or more.
- 2026-12-23: The CLI first in the docs (owner: "also add cli installataion and using as a priority in the docs,lets users go through cli"): `bun add -g temenos`, then `tmn new`, `tmn gen`, `tmn add`, `tmn dev` on the home page, the install page, the paths, the tutorials, the READMEs and the setup builder; the CLI guide is second in the sidebar; guides write `tmn`, with `bunx` as the way without installing and for CI, MCP and upgrades.
- 2026-12-23: Security review, second round (owner: "yes" to the three leftovers, then "yes" to 1.15.1; ADR-196): a request id that names a saga step is kept only from inside the system; PayPal webhooks older than four days are refused; `search.remove()` and filter values, `audit.list()` filters checked; `tmn client` writes the visitor's address into the `/api` route of five kits.
- 2026-12-23: Attack test against OWASP (owner: "a full test on every possible scenarios", "take owasp as base", "do and merge it"; ADR-197): short `Host` route mix-up, handlers whose promise was not awaited, query values in logs, gateway closed paths behind `//`, unsigned acting user in messages, the site proxy's forwarded host, redirects between services, tenant schema fall-through, secrets in service images, and smaller `tmn` items closed, each with a test.
- 2026-12-23: After the attack test (ADR-198): `tmn ai update` asks before installing a skill from a package outside `@temenosjs/`; release workflows run actions by commit id; `.env` of a new system is owner-only; generated Compose services drop capabilities.
- 2026-12-23: An installed `tmn` runs the app's own copy of `temenos` (owner: "do and merge it"; ADR-200), except for `tmn new`. Checked with a packed global install in apps on 1.14.0 and 1.15.0 from npm, a system of services, `tmn dev` and `tmn mcp`.
- 2026-12-23: Second security audit (ADR-201): nine testers, fixes for routing under TLS and odd `Host` values, storage keys, tenant filters in `resource()`, job tenants, saga replies, realtime rooms and logins, telemetry, the `tmn` tool and generated files. Regression tests in `audit2-*.test.ts`.
- 2026-12-23: The benchmarks compare with other frameworks (owner: "also compare with nest js express js and any other js frameowkrs"; ADR-202): Express, Fastify, Hono, Koa and NestJS in `tools/benchmarks/frameworks`, each with the packages people use with it; measured again on Bun 1.5.0 and Node 26; the page and the home section show one route at a time, from best to worst.
- 2026-12-24: A newcomer pass over the README, Installation and both tutorial parts, on the published 1.16.0: the quick start needs no database, the pages for Postgres say how to start one and create the login tables, every tutorial block can be pasted as shown, `tmn new` prints the database and migration steps, `tmn add` puts a database plugin before the login and the modules, and the benchmark chart "With nothing else on" says what each row does.
