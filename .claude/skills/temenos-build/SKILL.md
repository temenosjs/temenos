---
name: temenos-build
description: Design, build and test the Temenos framework (an opinionated, NestJS-style backend framework on Bun + Elysia, published to npm as `temenos`) phase by phase in its monorepo. Use for any work on the Temenos source - setting up the repo, running a phase or task, spikes, official plugins, the CLI, or checking work against the design.
---

# Building Temenos

Temenos is an opinionated backend framework for Bun + Elysia: NestJS's structure with a
fraction of the code. This skill is how to build it, one phase at a time, without drifting
from the agreed design. It is a clean framework build: no example or reference apps.

Works with any coding agent. The repo's `AGENTS.md` points here, so Codex, Cursor or others
follow the same workflow by reading this file and its references as plain markdown.

**Source of truth:** `design/DESIGN.md` in the repo (copied from `references/design.md` on
first setup). If the repo copy exists, it wins over the copy in this skill.

## Every session starts the same way

1. Read `design/DESIGN.md`, `design/PROGRESS.md` and `design/DECISIONS.md`.
   If the repo has no `design/` folder yet, this is the first session: follow
   `references/repo-setup.md` first.
2. Find the current phase and the next unchecked task in `PROGRESS.md`. Tell the user in one
   line which task you are taking.
3. Check versions of every external package the task touches (`references/versions-check.md`).
   Never write code against a library API from memory: read its current docs or source in
   `node_modules`, or run a spike.

## The loop for each task

1. **Restate** the task and the DESIGN.md section(s) it implements.
2. **Verify assumptions.** For every [VERIFY] item or third-party behavior the task relies on,
   confirm it with current docs or a small spike in `spikes/<topic>/`. If reality differs from
   the design, write an ADR (`references/templates.md`) and, if it changes the public API,
   stop and ask the user before continuing.
3. **Tests first.** Write behavior tests (`bun:test`), type tests for anything users see in
   their editor (Eden types, handler `user`, error codes), and OpenAPI snapshots for route
   features. See `references/quality-gates.md`.
4. **Implement** the smallest code that passes. Follow `references/conventions.md`.
   Only `packages/temenos/src/elysia/` may touch Elysia hooks, macros or internal types.
5. **Prove it with a fixture.** A small app inside the test suite that uses the feature the way
   a user would (no example or reference apps in the repo). If the feature changes how users
   write code, update the AI kit skills in `packages/temenos/ai/` too.
6. **Document it**: add or update the feature's docs page and TSDoc on every public export.
   If the `temenos-docs` skill is available, follow it; otherwise add at least a page stub
   with one tested example.
7. **Run the quality gates.** All must pass.
8. **Record**: add a changeset (`bunx changeset`), tick the task in `PROGRESS.md`, note any
   decisions in `DECISIONS.md`, commit with a conventional message (`feat(core): ...`).
9. Report to the user in two or three lines: what was done, anything that deviated from the
   design, what's next.

## Phases

Full task lists and exit criteria: `references/phases.md`.

| Phase | Goal | Exit check |
|---|---|---|
| 0 Spike | Prove the risky design points (DESIGN §26) | Every open question answered with an ADR |
| 1 Core | `createApp`, `env`, `routes`, macros, errors, validation, logger, OpenAPI, plugin API, testing basics | Fixture app: typed Eden client, docs, all defaults tested |
| 2 Data | Drizzle plugin, transactions, DB error mapping, columns, `paginate`, `listQuery`, `resource()` | Fixture CRUD + logic on real Postgres |
| 3 Auth & security | Better Auth + JWT, roles, ownership, headers, CORS, CSRF, rate limits, crypto, webhooks | 401/403/429/CSRF/webhook fixtures pass |
| 4 Background & services | Events + outbox, queue, cron + locks, mail, SMS, storage, cache/Redis | Contract suites + outbox/cron fixtures pass |
| 5 Operations | health/ready/metrics, redaction, idempotency, http client, circuit breaker | Production checklist passes |
| 6 CLI | `new`, `gen`, `add/remove`, `routes`, `doctor`, `db`, `eject`, plugin authoring, `--json` | New app grown via CLI only |
| 7 AI kit | `AGENTS.md`, skills, `llms.txt`, `tmn ai`, `tmn mcp` | Two different AI agents build the eval app from a description |
| 8 Docs & release | Docs site, `0.x` releases, `1.0` | Published with the user's approval |

Don't start a phase until the previous phase's exit check passes. Within a phase, tasks may
be reordered if dependencies require it.

## Rules

- **Public API = DESIGN.md §3.** Names, option names and behavior come from the design.
  Adding, renaming or removing anything public needs an ADR and the user's approval.
- **No DI container, decorators, `inject` lists or `.mount()`.** If a solution seems to need
  one, find another way or raise it with the user.
- **Prefer Bun built-ins** (`Bun.password`, `Bun.SQL`, Bun's S3 and Redis clients,
  `bun:test`) over new dependencies. Every new dependency in `packages/temenos` needs a reason
  in `DECISIONS.md`.
- **Never publish** to npm from this skill. Releasing is the `temenos-release` skill and needs
  the user's explicit go-ahead.
- **Stuck twice on a third-party behavior?** Stop guessing: build a minimal spike, record what
  you learned, and tell the user.
- Keep `PROGRESS.md` honest. Unfinished work stays unchecked, with a note.

## References

- `references/design.md`: the full design specification
- `references/phases.md`: tasks and exit criteria per phase
- `references/repo-setup.md`: first-session repo setup
- `references/conventions.md`: code style and internal architecture
- `references/quality-gates.md`: tests and checks that must pass
- `references/versions-check.md`: how to use the latest packages safely
- `references/templates.md`: PROGRESS.md, ADR, AGENTS.md/CLAUDE.md and changeset templates
- `assets/ai-kit/`: first draft of the AI kit Temenos ships to its users (Phase 7)
