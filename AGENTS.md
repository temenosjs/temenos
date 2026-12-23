# Temenos JS

Opinionated backend framework for Bun + Elysia (fixed module structure, less code).
Clean framework repo: no example apps; features are proven with test fixtures.

## Read first
- Design (source of truth): design/DESIGN.md
- Progress and next task: design/PROGRESS.md
- Decisions: design/DECISIONS.md · Versions checked: design/VERSIONS.md

## Workflows (plain markdown; open and follow them)
- Building the framework: .claude/skills/temenos-build/SKILL.md
- Documentation: .claude/skills/temenos-docs/SKILL.md
- Releasing to npm: .claude/skills/temenos-release/SKILL.md (never publish without explicit approval)

## Shortcuts
Claude Code users type these as slash commands. Any other agent: when the user says "next",
"status", "check" etc., open the matching file in .claude/commands/ and follow it.

| Command | Does |
|---|---|
| /next | Do the next unchecked task in design/PROGRESS.md, end to end |
| /status | Where the build stands |
| /check | Run every quality gate |
| /phase-review | Check the current phase's exit criteria |
| /spike <topic> | Investigate a risky question, propose an ADR |
| /adr <topic> | Draft a decision record |
| /versions | Check latest package versions |
| /docs [scope] | Write/update docs |
| /sync-kit | Align the AI kit with the current API |
| /release [next\|latest] | Prepare a release (never publishes without approval) |

## Commands
bun install · bun run typecheck · bun run lint · bun test · bun run test:types · bun run build
bun run e2e   # packed packages in a new app, over a real port (needs Postgres, Redis, Docker)
bun run k8s:smoke   # tmn gen infra k8s + helm output deployed on a kind cluster (needs Docker, kind, kubectl, helm)
docker compose up -d   # Postgres + Redis for e2e fixtures

## Hard rules
- Public API only as in design/DESIGN.md §3; changes need an ADR + the owner's approval.
- Only packages/temenos/src/elysia/ touches Elysia internals.
- No DI containers, decorators or inject lists.
- Verify third-party APIs against installed types or current docs, never memory.
- Keep packages/temenos/ai/ (the user-facing AI kit) in sync with any API change.
- Never use a booking app, driving school, students, instructors, slots or lessons in any example, test fixture, doc or skill; use books, members, loans, fines.
- Never mention or compare with other frameworks, except in the public benchmarks (`docs/guides/benchmarks.md`, `tools/benchmarks`; ADR-201).
- In docs, READMEs, TSDoc and messages the framework is called "Temenos JS" (ADR-193). Names in code stay: `temenos`, `@temenosjs/*`, `tmn`, `TemenosConfigError`.
