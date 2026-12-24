# Templates

## design/PROGRESS.md

```markdown
# Progress

Current phase: 0 — Spike
Last updated: YYYY-MM-DD

## Phase 0 — Spike
- [x] Repo setup done
- [ ] Spike 1 — macros  ← in progress (note: blocked on X)
...
(copy all phases from phases.md)

## Notes
- YYYY-MM-DD: short note on anything unfinished or surprising
```

## design/DECISIONS.md (ADR log)

```markdown
# Decisions

## ADR-001: <short title>
- Date: YYYY-MM-DD
- Status: proposed | accepted (by <user>) | superseded by ADR-00X
- Context: what we needed to decide, and why (link spike folder / DESIGN section)
- Options considered: A, B, C — one line each with trade-offs
- Decision: what we chose
- Consequences: what changes in DESIGN.md, the public API, docs, migration notes
```

Public API changes stay `proposed` until the user accepts them.

## AGENTS.md (repo root — read by any AI agent)

```markdown
# Temenos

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

## Commands
bun install · bun run typecheck · bun run lint · bun test · bun run test:types · bun run build
docker compose up -d   # Postgres + Redis for e2e fixtures

## Hard rules
- Public API only as in design/DESIGN.md §3; changes need an ADR + the owner's approval.
- Only packages/temenos/src/elysia/ touches Elysia internals.
- No DI containers, decorators or inject lists.
- Verify third-party APIs against installed types or current docs, never memory.
- Keep packages/temenos/ai/ (the user-facing AI kit) in sync with any API change.
- Never use a booking app, driving school, students, instructors, slots or lessons in any example, test fixture, doc or skill; use books, members, loans, fines.
- Never mention or compare with other frameworks, except in the public benchmarks (`docs/guides/benchmarks.md`, `tools/benchmarks`; ADR-202).
```

## CLAUDE.md (repo root)

```markdown
@AGENTS.md
```

## Changeset

```markdown
---
"temenos": minor
"@temenosjs/drizzle": patch
---

Add `errors({...})` with typed codes in Eden clients and automatic OpenAPI documentation.
```

Changeset text is user-facing (it becomes the changelog): say what users can now do.
