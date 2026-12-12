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

## Run 2: a different agent (for example Codex)

**Not run: no second agent was available (owner, 2026-12-12).** Phase 7 was closed on Run 1 alone; this run is carried into
Phase 8 and should be done before `0.1.0` (the claim that any agent can use the kit is untested until then).

| Check | Result |
|---|---|
| | |

Where it went wrong, and the text that caused it:

## Findings fed back

Run 1 needed none: the kit as it stood after Run 0's fixes was enough for Claude Code to pass every check. Run 2 (a different agent) is the one that can still show gaps.
