# AI kit evaluation

The Phase 7 exit check (`quality-gates.md`, "AI kit evaluation"): at least two different AI coding agents build the same
app from a description, using only the Temenos AI kit. What they get wrong is fed back into the kit, not into the framework,
unless it shows a real API problem. The app they build is thrown away.

## How to run it

```bash
bun scripts/eval.ts prepare ~/eval-run-1    # builds and packs the packages, makes the workspace and an empty database
```

Open **only that folder** in the agent (Claude Code, Codex, ...) and say:

> Read TASK.md and do it, using the Temenos AI kit.

Do not help it. When it says it is done:

```bash
bun scripts/eval.ts check ~/eval-run-1      # migrate, doctor, type-check, its own tests, the 11 acceptance tests
bun scripts/eval.ts clean ~/eval-run-1      # drop the databases and delete the folder
```

`prepare` needs Postgres (`docker compose up -d`) and network access for `bun install`. A fresh folder per agent and per
run. The task and its API contract are `packages/temenos/ai/eval/PROMPT.md`; the checks are
`packages/temenos/ai/eval/acceptance.template.ts` (they call only the routes in the contract, with real Better Auth sign-ups
and fake mail and queue). Nothing in the eval is published: `ai/eval` is excluded from the package.

What to record for each run (below): the agent and version, the pass/fail of each check, the transcript points where it went
wrong, and which sentence of `AGENTS.md` or which skill sent it there. Then fix that text, run the kit tests, and run again.

## Run 0: the harness against a solution written from the kit (2026-12-12)

Not an agent run: I (Claude, in the session that built the kit) built the app by following `AGENTS.md` and the skills, to prove
that the task is possible, the acceptance tests are satisfiable, and the harness works. It found these, all fixed:

| # | Found | Where it was wrong | Fix |
|---|---|---|---|
| 1 | The generated app could not run its own tests: `Cannot find module '@elysiajs/eden'` | `tmn new` did not list Eden, which `temenos/testing` needs and `temenos` only suggests; the repository's workspace had hidden it for six phases | Template (`new`, `new plugin`) adds `@elysiajs/eden` to devDependencies; test in `cli-new.test.ts` |
| 2 | `t.as({ id, role })` did not type-check | The kit and the testing guide showed `{ id, role }`; with Better Auth `AuthUser` also requires `email` and `name` | `AGENTS.md` and the testing guide say a full `AuthUser` is needed and to write a helper |
| 3 | A job run from a rollback test saw no rows; a listener's writes were committed for real (a row survived the rollback) | Jobs and listeners start a context of their own and did not join the test transaction like requests do | `runBound` attaches the test transaction (`test/rollback-jobs.test.ts`) |
| 4 | The same job still saw nothing when `testApp()` was called inside an async helper; a suite of ten tests ran the pool dry | `testApp()` and `ready()` join the *calling* code; an async helper's context does not reach the test. Apps held a connection until `stop()` | `AGENTS.md` and the testing guide say: create the app in the test body, stop it after each test |
| 5 | The contract of my own prompt was wrong three times | Lists are `{ data, meta }`, not `{ items }`; ids are numbers with `resource()`; a POST answers 201 | The contract follows the framework's defaults |

Result of `check` on that solution: **16 of 16** (5 project checks, 11 acceptance checks).

## Run 1: Claude Code (2026-12-12, run by the owner)

`bun scripts/eval.ts check` on the folder the agent left: **16 of 16** (5 project checks, 11 acceptance checks).

| Check | Result |
|---|---|
| An app exists in `apps/` | pass |
| Migrations apply to an empty database | pass |
| `tmn doctor` is clean | pass |
| The app type-checks | pass |
| The app's own tests pass | pass (28 tests; the bar is 8) |
| Every route needs a login | pass |
| Admin creates books, member cannot, both list them | pass |
| A loan is due in 14 days | pass |
| Input validated, unknown book is 404 | pass |
| Fourth open loan is `LOAN_LIMIT_REACHED`; returned loans do not count | pass |
| Members see only their own loans; another member gets 403; admin sees all | pass |
| On-time return makes no fine; returning twice is `ALREADY_RETURNED` | pass |
| A late return by an admin makes a fine of 500 paise per started day | pass |
| A member cannot choose the return time | pass |
| `send-due-reminder` is scheduled two days before the due date and emails the member | pass |
| `/docs/json` documents books, loans and fines | pass |

What the left-behind app shows (read from the files; no transcript was kept): three modules made with the generators and
wired by `tmn gen`; the transactional outbox switched on (`drizzle(db, { outbox })`), which `AGENTS.md` offers for events that
must survive a crash; `timezone` set; a second migration added after the first (`0001_fines_loan_fk`), so it noticed a missing
foreign key and fixed it through `tmn db generate`; its own tests share a `test/helpers.ts` and a `src/common/params.ts`;
no `@ts-ignore`, `any` or TODO anywhere; `tmn doctor` clean. Nothing in it works around the framework.

Where it went wrong, and the text that caused it: **not recorded.** The result gives no failing check to trace. The owner is
asked to add anything the agent got stuck on, asked about, or had to retry (the transcript is the evidence), since a pass can
hide wasted effort.

## Runs 2 and 3: other models, blind (2026-12-14)

**What was run, and what was not.** No other vendor's coding agent could run here: no Codex, Gemini or other agent
CLI is installed, there are no API keys for one, and the network allows no model API besides the session's own. So the
runs used two *different models* (Claude Sonnet 5.5 and Claude Haiku 5.5, Run 1 was Opus) in the same agent harness,
each started cold with no repository context, told to work only inside its prepared folder, and given exactly the
prompt above. That proves the kit is enough for weaker models; it does not prove it for another vendor's agent or
tool-calling conventions. A Codex or Gemini CLI run by the owner is still the stronger test.

`bun scripts/eval.ts check`: **16 of 16 for both** (Sonnet 18 own tests, about 3 minutes; Haiku 21 own tests,
about 8 minutes). Both apps: three modules, Better Auth with a `role`, pg-boss, Resend, a per-member advisory lock for
the loan limit, fines written in the return's transaction.

| Check | Run 2 (Sonnet) | Run 3 (Haiku) |
|---|---|---|
| An app exists in `apps/` | pass | pass |
| Migrations apply to an empty database | pass | pass |
| `tmn doctor` is clean | pass | pass |
| The app type-checks | pass | pass |
| The app's own tests pass | pass (18) | pass (21) |
| Every route needs a login | pass | pass |
| Admin creates books, member cannot, both list them | pass | pass |
| A loan is due in 14 days | pass | pass |
| Input validated, unknown book is 404 | pass | pass |
| Fourth open loan is `LOAN_LIMIT_REACHED`; returned loans do not count | pass | pass |
| Members see only their own loans; another member gets 403; admin sees all | pass | pass |
| On-time return makes no fine; returning twice is `ALREADY_RETURNED` | pass | pass |
| A late return by an admin makes a fine of 500 paise per started day | pass | pass |
| A member cannot choose the return time | pass | pass |
| `send-due-reminder` is scheduled two days before the due date and emails the member | pass | pass |
| `/docs/json` documents books, loans and fines | pass | pass |

Each agent reported where it got stuck, guessed or retried. Every point was checked against the code before the kit
was changed (two were not reproducible: the typed client's `loans({ id }).return.post({})` and `books.post(...)` both
type-check):

| # | Where it went wrong | Text that caused it | Fix |
|---|---|---|---|
| 1 | `tmn db generate` silently left the loans and fines tables out (Sonnet) | Nothing says `gen module` does not export tables from `src/database/schema.ts` (`gen resource` does) | `AGENTS.md`, new-app and feature skills, debug table, `gen_module` MCP description |
| 2 | A member could create books until noticed (both) | `gen resource` writes `create: 'auth', update: 'auth'`; the kit never says so | `AGENTS.md`, skills, `gen_resource` MCP description |
| 3 | Almost used `IdParam` with serial ids (Sonnet) | `AGENTS.md` lists `IdParam` without saying it is a uuid | `AGENTS.md`: uuid, and `t.Numeric()` for serial ids |
| 4 | Contradiction: 422 or 400 for bad input (Sonnet) | Common-schemas guide said `422` | Guide says `400 VALIDATION_FAILED` |
| 5 | Long type error on a list handler (both) | `paginate()` shown without its row type | `AGENTS.md`, lists guide, debug table |
| 6 | Unsure whether to schedule from a listener or after the transaction; listeners need a flush in tests (Sonnet) | Jobs text did not say listeners run in the background | `AGENTS.md`, jobs guide |
| 7 | Guessed the shape of `t.queue.scheduled()` and a `json` option on `t.request()` (Sonnet) | Not documented; `json` does not exist and was silently ignored | `AGENTS.md`, testing guide |
| 8 | `400 Request body is required` on a POST with no body (Haiku) | Not mentioned | `AGENTS.md`, debug table: `t.Optional(...)` |
| 9 | Module loop shown by `tmn graph` while `tmn doctor` passed (Haiku) | New-app skill says `tmn graph` "no module loops" next to doctor "must be clean" | `AGENTS.md`, skill, MCP `graph`/`doctor` descriptions say what each checks |
| 10 | One failed assertion made every later test time out (Haiku) | Testing guide table said "call `t.stop()` in `afterAll`" | Guide and `AGENTS.md`: `afterEach`, and why |
| 11 | Rows from its own smoke run broke `meta.total` assertions (Haiku) | Not mentioned | `AGENTS.md`: rollback hides only the test's writes |
| 12 | Unsure whether a `warn` means doctor is not clean (both) | Skill: "must be clean" | `AGENTS.md`, skill, MCP: clean is no `error`; report a `warn` |
| 13 | `tmn doctor` failed until `.env` was fully filled (Sonnet) | Skill only said `cp .env.example .env` | New-app skill lists what to fill, and `tmn env --json` |
| 14 | Skill says "ask once", the task says do not ask (both) | New-app skill step 1 | Skill: when you cannot ask, decide and say so |
| 15 | Tutorial shows `t.as({ id, role })` (Haiku) | Fails to type-check with Better Auth | Tutorial points to the full-user rule |

Not changed (framework behaviour, left for the owner, see "Still open" in the example-service notes): `gen resource`'s
default `access`, `gen module` not exporting tables, `tmn doctor` not failing on module loops, `/docs/json` listing
`/books/` with a trailing slash.

## Findings fed back

Run 1 needed none. Runs 2 and 3 passed every check but showed 15 places where the kit was silent or wrong; the
table above lists them and the fix for each (the same change also covers the 0.2.0 behaviour changes: a `resource()`
`PATCH` needs `version`, and a plugin that fails to start exits 1). A run with another vendor's agent is still open.
