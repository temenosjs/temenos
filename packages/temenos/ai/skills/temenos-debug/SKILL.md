---
name: temenos-debug
description: Diagnose and fix failures in a Temenos JS app - failing tests, unexpected HTTP status or error codes, validation errors, auth 401/403, startup env errors, jobs not running, plugin problems. Use when something in a Temenos JS project doesn't work as expected.
---

# Debug a Temenos JS app

## 1. Gather facts before changing code

- `tmn doctor --json` — env, database, migrations, module rules, version compatibility.
- `tmn routes --json` — the route's real path, auth, role, schemas, errors, and whether it comes
  from a module, `resource()` or a plugin.
- Reproduce: the failing test, or the request with its response body. Every error response has
  `code` and `requestId`; find that `requestId` in the logs (JSON lines; set `LOG_FORMAT=json`
  when you read them from a terminal). For more detail on one part only, run with
  `logger: { levels: { <module|plugin|job>: 'debug' } }` instead of `LOG_LEVEL=debug` for everything.

## 2. Common causes

| Symptom | Likely cause | Check |
|---|---|---|
| App exits at startup listing env vars | Missing/invalid env | `.env` vs `src/config/env.ts` and plugin env; `tmn env --json` with `@temenosjs/devtools` |
| App exits 1 at startup naming a plugin | That plugin's `onStart` threw (missing URL, service down) | The logged cause; the plugin's env and service. Never catch it to keep serving |
| 400 "Request body is required" | The route declares `body`, the client sent none | `body: t.Optional(...)` if the body may be left out |
| 400 on a `resource()` `PATCH` | Table has `version()`; the body has no `version` | Send the `version` the client read |
| Migration leaves a table out | A hand-made schema file is not exported from `src/database/schema.ts` (`tmn gen` adds it) | Add `export * from '../modules/<m>/<m>.schema'`, then `tmn db generate` again |
| 403 creating a row with a generated `resource()` | Writes start admin-only | Set `access.create` / `update` to the rule you need |
| doctor `warn module-loops` | Two modules import each other (no file cycle) | Make it one way: an event, or one module owns both tables |
| Every test after one failure times out | A failed test skipped its `t.stop()`; its transaction holds locks | Stop apps in `afterEach` |
| Long type error on a list handler | `paginate()` rows untyped against `paginated(Row)` | `paginate<typeof table.$inferSelect>(...)` |
| 400 `VALIDATION_FAILED` | Input doesn't match schema (see `fields`) | Schema in `*.schema.ts`; transforms (phone/email) |
| 401 | Route requires login (default) | Add `public: true` only if it should be public; test with `t.as(userId)` |
| 403 | `role` / `access` / ownership check | Route `role`, `resource()` `access`, service checks |
| 409 `DUPLICATE` / custom code | Unique constraint | Data, or map the constraint in `errors({ X: [409, '…', { constraint }] })` |
| 409 `STALE_VERSION` | Concurrent update with `version()` | Reload and retry in the client |
| 500 with `requestId` | Unhandled error | Logs for that `requestId`; dev mode shows stack |
| Field missing in response | Response schema filters unknown fields | Add the field to the `response` schema |
| `mail.send()` "no provider installed" | Contract without plugin | `tmn add resend` (or another provider) |
| Event listener didn't run | Transaction rolled back, or not flushed in tests | `await t.events.flush()` (also before `t.queue.scheduled`); check the transaction |
| Job/cron didn't run | Queue plugin missing/not started, lock held | `tmn doctor`; queue plugin health in `/ready` |
| Everything is slow now and then | One handler computes for long | The log line `the event loop was blocked` and its `running`; move that work to a job in another process |
| One route is slow | A query without an index, or a query per row | Log lines `slow query` and `N+1`; `queries` and `queriesMs` on the request's line |
| Memory grows for days | A map or list that is never emptied, listeners added per request | `ops: { heap: true }` + `HEAP_TOKEN`: compare `GET /heap` an hour apart |
| Eden types are `any` | Route chain broken or not `.use()`d in `app.ts` | `export type App = typeof app`; module added with `.use()` |

## 3. Fix

Fix the cause in the right file of the module (schema/service/routes), add a test that would
have caught it, then run `tmn test` and `tmn doctor --json`.

## 4. Report

What failed, the cause, the fix, and the test added. If the cause looks like a Temenos JS bug,
prepare a minimal reproduction and tell the user; don't patch `node_modules`.
