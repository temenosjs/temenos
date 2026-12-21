# Production-readiness audit

Done 2026-12-13, at the request of the owner, against the Elysia best-practice page
(<https://next.elysiajs.com/essential/best-practice/>, read that day) and a production checklist.
Method: read the code, ran probes against a real server where a claim could be tested, ran `bun audit`.
Not covered: load behaviour beyond `design/BENCHMARKS.md`, a third-party penetration test, hosted databases.

## Fixed during the audit

| # | Finding | Fix |
|---|---|---|
| A1 | **Body limit bypass.** A body sent in chunks (no `Content-Length`) skipped the limit: a 6 MB body was accepted against a 1 MB limit, bounded only by the server's 128 MB default. Probed on a real server. | The server's `maxRequestBodySize` is set (lazily, at `listen`) to twice the largest limit in the app; declared lengths still get the standard 413 body. Tests over a real connection. |
| A2 | **CI did not run the database tests.** The workflow mapped Postgres to port 5432 and set no URL, while the tests look on 54329 and skip with a warning when nothing answers; MySQL and the Neon proxy were not started at all. | CI starts every service from `docker-compose.yml`, and also runs `pack:smoke`. |
| A3 | **JWT verification was permissive.** No algorithm was pinned (a shared-secret key accepted HS256, HS384 and HS512) and a token without `exp` never expired. | `HS256` only for a secret, the key-pair algorithms for `jwks`, never `none`; `exp` is required. Tests for both. |
| A4 | **A timed-out request kept running** and its database transaction could still commit after the client was told `408`. | The request is marked cancelled when the timeout answers; `transaction()` refuses to open and rolls back at the end of its callback (events and after-commit work included) with `REQUEST_TIMEOUT`. Guides recommend `statement_timeout`. No new public API (an `AbortSignal` for routes was left out). |
| A5 | **Unhandled rejections and uncaught exceptions** were printed raw by the runtime and never reached the error tracker. | Handlers installed while the server listens: a rejection is logged and sent to `ErrorTracker` and the app keeps running; an uncaught exception is logged, sent, then a shutdown of at most 5 s and exit code 1. |
| A6 | **Per-instance defaults** (rate limits, idempotency keys, cache) were silent in production. | One warning per app in production when they fall back to memory, and a `shared-state` check in `tmn doctor` until `@temenos/redis` is installed. |

## Open findings

| # | Severity | Finding | Recommendation |
|---|---|---|---|
| O3 | Medium | ~~**No deployment story**~~ fixed in ADR-091 (`tmn new` writes a `Dockerfile` and `.dockerignore`, built and run by `bun run docker:smoke` in CI; the deployment guide has a Docker section); was: **No deployment story.** `tmn new` writes no Dockerfile, `.dockerignore` or CI file, and there is no deployment guide (health checks, `SIGTERM`, `tmn build --binary`, environment). | A deployment guide, and `tmn new --deploy docker` (or an always-on Dockerfile) tested by building it. |
| O5 | Low | ~~**No tracing**~~ fixed in ADR-080 (`Tracing` contract, `@temenos/opentelemetry`); was: **No tracing** (OpenTelemetry is item `ADR-079`, not built). Request ids reach logs and responses; whether they travel on outgoing HTTP calls is unverified. | Build the OpenTelemetry plugin; check the http client forwards `x-request-id`. |
| O6 | Low | ~~`bun audit` not in CI~~ fixed 2026-12-19: `bun run audit` (`scripts/audit.ts`, CI and release) fails on any advisory in a runtime dependency, and on any in the whole tree that `scripts/audit-allowed.json` does not list with the reason it cannot reach a user (Effect and semver fixed by root `overrides`; esbuild 0.18 under drizzle-kit and minimatch 10 under typedoc listed, no fix fits their dependents). Before that, 2026-12-14: CI and release run `bun audit --production` (fails on any advisory in a runtime dependency) and a full `bun audit` that is reported only. Was: `bun audit`: 2 advisories, both in development tools (drizzle-kit's `esbuild` dev server; the Prisma CLI's `effect`). Neither is in a runtime path of `temenos` or the plugins. | Re-check at each release; add `bun audit` to CI as a warning. |
| O7 | Low | ~~Silent skips~~ fixed 2026-12-19: CI, release and the Elysia canary run `bun run test:ci`, which writes a JUnit report and fails on any skipped or todo test that `scripts/allowed-skips.json` does not list (only the hosted-database tests, run by `hosted-db.yml`). This catches skips for a missing tool or variable too, not only a missing service. Before that, 2026-12-14: `scripts/require-services.ts` (test preload) fails the run when `REQUIRE_SERVICES=1` (set in CI and release) and a `docker-compose.yml` service does not answer. Was: Tests skip with a warning when a service is down, so a missing service looks like a pass. | An environment switch (`REQUIRE_SERVICES=1`, set in CI) that turns a skip into a failure. |
| O8 | Info | Throughput of a database-backed GET is 76–85% of a hand-written equivalent (`design/BENCHMARKS.md`); about 19% of CPU is Temenos's layers. | Nothing actionable found; re-measure before 1.0. |
| O9 | Info | Pre-release: no published version, no users, API not frozen, one of two agent evaluations done, hosted database services: Neon (every run, since 2026-12-19, PR 84) and Supabase (since 2026-12-20, PR 94) tested in CI; PlanetScale and Turso run once their secrets are set. | Phase 8. |

## Against the Elysia best-practice page

| Recommendation | Temenos |
|---|---|
| Feature folders with controller, service, model | Yes: `<name>.routes.ts`, `<name>.service.ts`, `<name>.schema.ts` per module, generated by `tmn gen module`. |
| Controller owns HTTP; services take plain values and know nothing of HTTP | Yes for the generated service ("nothing in here knows about HTTP"). A service may still read `currentUser()` / `currentTenant()` from the request context, which the page advises against; tests then need `runWithContext`. Deliberate: it keeps handlers short. |
| Derive types from schemas, not duplicate interfaces | Yes: TypeBox schemas; `fromTable()` for rows. |
| No base controller classes, no pass-through layers | Yes. |
| Prefer typed error classes; thrown errors are not inferred by Eden | `errors({...})` factories are thrown, and a route's `errors` option declares them: the Eden client gets the codes per status (checked by the type tests). |
| Not a DI framework | Yes: no container, decorators or inject lists (hard rule). |
| Entry point separate from the app; test with `app.handle` | Yes: `src/main.ts` listens, `src/app.ts` exports the app and its type; `testApp()` wraps `handle`. |
| Validated environment variables | Yes: `defineEnv`, secrets redacted from logs. |
| Release resources in `onStop` | Yes: plugins stop in reverse start order within a 30 s graceful shutdown; readiness turns 503 first. |
| Per-request values with `derive`, singletons with `decorate` | `derive` for user and tenant; request state lives in an `AsyncLocalStorage` context, not on the Elysia context. |
| Model files named `[Path][Method]` | Not followed: schemas are named for what they describe (`BookItem`), not for a route. |

## Verified as already sound

Security headers and CORS defaults; CSRF check for cookie sessions; `trustProxy` off by default (a forged
`X-Forwarded-For` is ignored); request-id validation; timing-safe comparison for tokens, webhook signatures
and signed URLs; list `limit` capped at 100; metric labels are route patterns (bounded series); redaction of
`authorization`, `cookie` and fields marked `secret`/`pii`; generic 500 bodies outside development; graceful
shutdown drains in-flight requests; `alg: none` rejected; SQL built from user input is parameterised or checked
against a fixed list (table and schema names are validated identifiers).
