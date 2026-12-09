# Decisions

Format: see `.claude/skills/temenos-build/references/templates.md`.

## ADR-000: Starting decisions
- Date: 2026-12-09
- Status: accepted (by owner)
- Decision: Temenos is an opinionated backend framework on Bun + Elysia, Bun only, MIT license.
  Plain-object services with imports (no DI container, decorators or inject lists). Fixed
  NestJS-like structure: every module has routes, service, schema and test files. One way to
  add anything: `.use()`; plugins via `definePlugin`. Ships an AI kit for any coding agent.
  Clean framework repo: no example or reference apps; test fixtures only.
- Consequences: see design/DESIGN.md.

## ADR-001: Users can give Temenos their own name — deferred
- Date: 2026-12-09
- Status: deferred (by owner) — not in 1.0; revisit after 1.0
- Idea: (1) project brand — `brand: { name, cli }` in temenos.config.ts so `acme gen module …`
  works; (2) company distributions — `defineDistribution` packages that re-export Temenos with the
  company's name, CLI, plugins, defaults, templates and AI rules.
- Constraints if picked up: Temenos stays installed underneath (plugins depend on `temenos`; npm
  aliases break them); the real name stays visible (`--version`, doctor, AGENTS.md); keep the MIT
  notice.
- For now: nothing to build. Avoid hard-coding the CLI name in many places, so this stays easy later.
