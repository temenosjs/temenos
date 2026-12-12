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

## Run 1: Claude Code

Not run yet. Needs the owner to run it (no agent CLI on the build machine).

| Check | Result |
|---|---|
| | |

Where it went wrong, and the text that caused it:

## Run 2: a different agent (for example Codex)

Not run yet.

| Check | Result |
|---|---|
| | |

Where it went wrong, and the text that caused it:

## Findings fed back

(none yet from agent runs)
