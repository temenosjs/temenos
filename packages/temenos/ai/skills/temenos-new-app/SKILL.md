---
name: temenos-new-app
description: Create a complete, tested backend app with the Temenos framework (Bun + Elysia) from a plain-language description - requirements, module plan, project creation, implementation, migrations, tests and a clean doctor check. Use when a user wants to start a new Temenos project or turn an idea into a working API.
---

# New Temenos app, end to end

Goal: from "here's what I want" to a running app that passes `tmn doctor` and its tests,
built the Temenos way. Work in small verified steps; show the user progress after each stage.

## 1. Understand the app (ask once, briefly)

Collect, in one message, only what you can't reasonably assume:
- What the app does and who uses it (roles: e.g. admin, staff, customer)
- Main things it stores (entities) and the key rules ("max 3 loans", "14-day loan period")
- Notifications (email/SMS/WhatsApp), payments, file uploads, scheduled tasks
- Preferences: database (default Postgres + Drizzle), auth (default Better Auth),
  queue (default pg-boss), mail provider, validation (default TypeBox), timezone/currency

If the user wants you to decide, or you cannot ask (told not to, or running unattended), use the defaults
and the most likely reading of the description, and say which ones you used.

## 2. Plan (show the user before building)

Write a short plan:
- **Modules**: one per entity or capability. Mark each as `resource` (mostly CRUD) or
  `module` (custom logic).
- **Per module**: tables + key columns, routes with roles, business rules → error codes,
  events, jobs/cron.
- **Plugins**: from the stack (`tmn add <plugin>`) plus any custom integration.
- **Cross-module flows**: e.g. "loan created → schedule reminder → email".

Keep it to one screen. Start building right away unless the user asked to review first.

## 3. Create the project

```bash
bunx temenos@latest new <app-name> --yes --install \
  --database postgres --auth better-auth --queue pg-boss --mail resend --validation typebox --json
cd <app-name>
cp .env.example .env
```

Flags: `--database postgres|none`, `--auth better-auth|jwt|none`, `--queue pg-boss|bullmq|none`,
`--cache redis|none`, `--mail resend|none`, `--validation typebox|zod`, `--no-docs`, `--no-git`.
Better Auth and pg-boss need the database. `--json` returns `{ name, dir, answers, files, nextSteps }`.
A flag you leave out takes its default; say which defaults you used.

Then read `AGENTS.md` and `node_modules/temenos/llms.txt`. From here on, the installed version is
the source of truth; if anything below disagrees with it, follow the installed version.

Fill `.env` with local values before any `tmn` command that loads the app (`tmn doctor` does):
`DATABASE_URL` for a Postgres you can reach (the app does not start one for you), a random
`BETTER_AUTH_SECRET` of 32+ characters, `MAIL_FROM`, and a placeholder `RESEND_API_KEY` in development.
With `@temenosjs/devtools` (`tmn add devtools --yes`), `tmn env --json` lists what is missing or invalid. Ask the user for real secrets only when needed (never invent API keys).
Run `tmn db generate` and `tmn db migrate` once the first tables exist.

## 4. Build module by module

For each module in dependency order (things others depend on first):

1. Generate: `tmn gen resource <name> --json` (then set its `access`: create and update start as
   any logged-in user) or `tmn gen module <name> --json` (then export its tables from
   `src/database/schema.ts` yourself); add `tmn gen job <name> --module <m>`,
   `tmn gen event <name> --module <m>` and `tmn gen error <CODE> --module <m> --status 409` as the rules need them.
2. `*.schema.ts`: table(s) with `timestamps()` (+ `softDelete()`, `version()` where edits can
   race), API schemas via `fromTable` / `t`, `errors({...})` for every business rule, `event(...)`s.
3. `*.service.ts`: plain object; `transaction()` for multi-step writes; throw module errors;
   `emit()` events; `queue.add(job, …)` for delayed work; `cron(...)` for schedules.
4. `*.routes.ts`: `resource()` with `access`, or `routes()` calling the service; `role` on
   protected routes, `public: true` only where intended; module `errors`.
5. `*.test.ts`: tests for every rule and error code (use `testApp(app, { database: 'rollback' })`,
   factories, `t.as(userId)`), plus at least one 401/403 check.
6. `tmn db generate --json`, read the new SQL and its `warnings`, `tmn db migrate` (local database only), then `tmn test`.

Don't move to the next module until this one's tests pass.

## 5. Wire cross-module flows

Listeners (`on(Event, …)`) live in the service of the module that reacts. Notifications usually
get their own module. Test each flow end to end (event flushed, job scheduled, mail/SMS fakes).

## 6. Finish

```bash
tmn doctor --json      # no check with status error (exit 0); report any warn
tmn test
tmn routes --json      # sanity-check access on every route
tmn graph --json       # "cycles": [] (doctor checks file imports, not module loops)
```

Report to the user: what was built (modules, main routes, flows), how to run it
(`tmn dev`, docs at `/docs`), which defaults you chose, what needs real secrets, and any
open questions. Don't deploy or publish anything unless asked.

## Rules

- Follow the fixed 4-file module structure; use `tmn gen` instead of creating wiring by hand.
- Every business rule has an error code and a test.
- Never weaken security defaults to make something work; ask the user instead.
- If a command fails, read its `--json` error and `tmn doctor` before changing code.
