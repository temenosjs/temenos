# First session: repo setup

Ask the user once (one question, with these defaults pre-filled):
- Repo location/name (default: `temenos`, GitHub `<user>/temenos`)
- npm scope created? (`@temenosjs` org on npmjs.com) — if not, remind them; don't block on it

Then:

## 1. Check tools

```bash
bun --version          # need >= 1.2; record exact version
git --version
gh --version           # optional, for repo + CI
```

## 2. Create the monorepo

```
temenos/
├── package.json              workspaces: ["packages/*", "plugins/*", "docs"]
├── bunfig.toml
├── tsconfig.base.json        strict, ESNext, moduleResolution "bundler", declaration
├── biome.json                lint + format (verify current Biome version)
├── .changeset/               bunx changeset init
├── .github/workflows/        ci.yml (gates), release.yml (temenos-release skill)
├── AGENTS.md                 from templates.md (read by any agent: Codex, Cursor, Claude…)
├── CLAUDE.md                 one line: @AGENTS.md
├── .claude/skills/           temenos-build, temenos-docs, temenos-release (Claude Code loads them;
│                             other agents reach them through AGENTS.md)
├── design/
│   ├── DESIGN.md             copy of references/design.md
│   ├── DECISIONS.md          ADR log (templates.md)
│   ├── PROGRESS.md           from phases.md as checkboxes
│   └── VERSIONS.md           package versions checked, with dates
├── packages/
│   └── temenos/
│       ├── package.json      name "temenos", exports, bin, peerDeps elysia (see conventions.md)
│       ├── ai/                   the AI kit shipped to users (DESIGN §22), seeded from
│       │                         assets/ai-kit/ of this skill
│       ├── src/
│       │   ├── index.ts          public API only (matches DESIGN §3)
│       │   ├── schemas.ts        subpath temenos/schemas
│       │   ├── time.ts           subpath temenos/time
│       │   ├── testing/          subpath temenos/testing
│       │   ├── cli/              bin entry + commands
│       │   ├── elysia/           THE ONLY place touching Elysia hooks/macros/internal types
│       │   ├── context/          AsyncLocalStorage request + transaction context
│       │   ├── errors/
│       │   ├── validation/
│       │   ├── plugins/          definePlugin, registry, contracts
│       │   ├── security/
│       │   ├── background/       events, outbox, jobs, cron
│       │   ├── services/         mail/sms/storage/cache/logger/http proxies
│       │   └── openapi/
│       └── test/
│           ├── types/            type tests
│           └── snapshots/        OpenAPI snapshots
├── plugins/                  one folder per official plugin: drizzle, better-auth, jwt, pg-boss,
│                             bullmq, redis, resend, msg91, s3, sentry, zod …
├── spikes/                   Phase 0 experiments (not published)
└── docs/                     docs site (temenos-docs skill)
```

## 3. Install the base dependencies (latest versions — see versions-check.md)

```bash
bun add -d typescript @types/bun @biomejs/biome @changesets/cli
cd packages/temenos && bun add -d elysia @elysiajs/eden @elysiajs/openapi
# elysia is a peerDependency of temenos AND a devDependency for its own tests
```

## 4. Local services for tests

`docker-compose.yml` at the root with Postgres (latest stable) and Redis, used by fixture e2e
tests. Tests read `DATABASE_URL`/`REDIS_URL` from `.env.test`.

## 5. CI (`.github/workflows/ci.yml`)

On every push/PR: install, typecheck, lint, unit tests, type tests, fixture e2e tests (with
Postgres and Redis services), OpenAPI snapshot check, build all packages, `npm pack --dry-run`
per package.
Plus a weekly scheduled job against `elysia@latest` and `elysia@next`.

## 6. Make the repo agent-agnostic

- Write `AGENTS.md` (templates.md) and `CLAUDE.md` containing `@AGENTS.md`.
- Make sure the `temenos-build`, `temenos-docs` and `temenos-release` skill folders are in
  `.claude/skills/` (already there if the repo started from the starter pack). `AGENTS.md`
  lists them by path so other agents (Codex, Cursor, …) open them as plain markdown.
- If `AGENTS.md`, `CLAUDE.md` or `design/` already exist (starter pack), keep them and only
  fill in what's missing.
- Copy `assets/ai-kit/` from this skill into `packages/temenos/ai/` (the user-facing kit),
  renaming each `skills/*/SKILL.template.md` to `SKILL.md`.

## 7. First commit

`chore: initialize temenos monorepo`, then tell the user the repo is ready and start Phase 0.
