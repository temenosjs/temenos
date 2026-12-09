---
name: temenos-debug
description: Diagnose and fix failures in a Temenos app - failing tests, unexpected HTTP status or error codes, validation errors, auth 401/403, startup env errors, jobs not running, plugin problems. Use when something in a Temenos project doesn't work as expected.
---

# Debug a Temenos app

## 1. Gather facts before changing code

- `tmn doctor --json` — env, database, migrations, module rules, version compatibility.
- `tmn routes --json` — the route's real path, auth, role, schemas, errors, and whether it comes
  from a module, `resource()` or a plugin.
- Reproduce: the failing test, or the request with its response body. Every error response has
  `code` and `requestId`; find that `requestId` in the logs (JSON lines).

## 2. Common causes

| Symptom | Likely cause | Check |
|---|---|---|
| App exits at startup listing env vars | Missing/invalid env | `.env` vs `src/config/env.ts` and plugin env |
| 400 `VALIDATION_FAILED` | Input doesn't match schema (see `fields`) | Schema in `*.schema.ts`; transforms (phone/email) |
| 401 | Route requires login (default) | Add `public: true` only if it should be public; test with `t.as(userId)` |
| 403 | `role` / `access` / ownership check | Route `role`, `resource()` `access`, service checks |
| 409 `DUPLICATE` / custom code | Unique constraint | Data, or map the constraint in `errors({ X: [409, '…', { constraint }] })` |
| 409 `STALE_VERSION` | Concurrent update with `version()` | Reload and retry in the client |
| 500 with `requestId` | Unhandled error | Logs for that `requestId`; dev mode shows stack |
| Field missing in response | Response schema filters unknown fields | Add the field to the `response` schema |
| `mail.send()` "no provider installed" | Contract without plugin | `tmn add resend` (or another provider) |
| Event listener didn't run | Transaction rolled back, or not flushed in tests | `await t.events.flush()`; check the transaction |
| Job/cron didn't run | Queue plugin missing/not started, lock held | `tmn doctor`; queue plugin health in `/ready` |
| Eden types are `any` | Route chain broken or not `.use()`d in `app.ts` | `export type App = typeof app`; module added with `.use()` |

## 3. Fix

Fix the cause in the right file of the module (schema/service/routes), add a test that would
have caught it, then run `tmn test` and `tmn doctor --json`.

## 4. Report

What failed, the cause, the fix, and the test added. If the cause looks like a Temenos bug,
prepare a minimal reproduction and tell the user; don't patch `node_modules`.
