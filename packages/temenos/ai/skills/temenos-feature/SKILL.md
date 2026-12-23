---
name: temenos-feature
description: Add or change a feature in an existing Temenos JS app (Bun + Elysia) the Temenos JS way - choose module vs resource vs plugin, generate files, implement schema/service/routes, error codes, events and jobs, migrations and tests. Use for any new endpoint, business rule, notification, background job or entity in a Temenos JS project.
---

# Add or change a feature

## 1. Orient (always)

- Read `AGENTS.md`, then check the installed API: `node_modules/temenos/llms.txt`.
- `tmn routes --json` and `tmn doctor --json` to see the current state.
- Find the module(s) involved: `src/modules/<name>/`.

## 2. Decide where it goes

| The feature is… | Do |
|---|---|
| A new entity, mostly CRUD | `tmn gen resource <name>`, then set its `access` (writes start admin-only) |
| A new entity or capability with logic | `tmn gen module <name>` |
| A change to an existing entity's rules or routes | edit that module's 4 files |
| A reaction to something another module does | `on(Event, …)` in the reacting module's service |
| Delayed or scheduled work | `job(...)` + `queue.add` / `cron(...)` in the service |
| A third-party service (mail, SMS, storage, cache, queue) | `tmn add <plugin>`; use `mail`/`sms`/… from `temenos` |
| "Who changed this?", a change history | `auditTable()` + `resource(table, { audit: true })` or `updateAudited()`; `audit.record()` for a business step |
| Reusable across apps | a plugin (see the `temenos-plugin` skill) |

## 3. Implement in this order

1. **Schema** (`*.schema.ts`): columns/tables, input/output schemas, new `errors` entries
   (one per rule the user can hit), new events. Use the helpers from `@temenosjs/drizzle/columns`
   rather than hand-rolling columns: `...timestamps()`, `...softDelete()`, `...version()`,
   `...audited(users)`, `money(...)`, `encrypted(...)`. Rows two people may edit at once get
   `...version()` and are written with `updateVersioned()`; with `version()` a `resource()` `PATCH`
   body must carry the `version` the client read.
2. **Migration**: `tmn db generate` (review the SQL; flag anything destructive to the user),
   `tmn db migrate` on the local database.
3. **Service** (`*.service.ts`): logic; `transaction()` around multi-step writes; throw errors;
   `emit()`; jobs.
4. **Routes** (`*.routes.ts`): route with `body`/`query`/`params`/`response`, `role` or
   `public`, add new errors to the module `errors`. Routes only call the service. For a plain
   CRUD table use `resource(table, { access, hide, filter, sort, search })` instead of writing
   the five routes by hand, and add anything extra to the instance it returns.
5. **Tests** (`*.test.ts`): happy path, each error code, auth (401/403), and side effects
   (`await t.events.flush()` first, then `t.queue.scheduled(job)`, `t.mail.sent`). Stop each test
   app in `afterEach`.

## 4. Verify

```bash
tmn test
tmn doctor --json
tmn routes        # confirm path, role and errors of the new/changed routes
tmn client        # only when temenos.config.ts has `clients`: the sites' types follow the routes
```

## 5. Report

Two or three lines: what changed (routes, rules, migrations), anything the user must do
(new env vars, secrets, running the migration elsewhere), and follow-ups.

## Rules

- Keep the 4-file structure; don't add files inside modules (shared code → `src/common/`).
- Don't query the database from routes; don't import another module's `*.routes.ts`.
- Don't change existing error codes or response shapes silently — they're part of the API;
  tell the user if a change is breaking for clients.
- Ask before destructive migrations (dropping columns/tables, changing types with data).
