# Using the latest packages safely

Libraries in this stack move fast (Elysia, Better Auth, Drizzle, Zod, Bun itself). Knowledge from
training data is often outdated. Rules:

## At the start of each phase

1. For every package the phase touches, get the current version:
   ```bash
   npm view elysia version
   npm view elysia dist-tags          # see `next`/`beta` too
   npm view @elysiajs/openapi version
   ```
2. Read the changelog / release notes since the version in `design/VERSIONS.md`
   (GitHub releases page, CHANGELOG.md in the repo, or `node_modules/<pkg>/CHANGELOG.md`).
3. Install the latest stable (`bun add <pkg>@latest`), never a pre-release unless an ADR says so.
4. Update `design/VERSIONS.md`: package, version, date checked, notes (breaking changes, new APIs
   relevant to Temenos).

## Before using any third-party API

In order of preference:
1. The package's official docs (web fetch, if available in the session).
2. The installed source and `.d.ts` files in `node_modules/<pkg>/` — always available, always
   matches the installed version.
3. A spike in `spikes/` that exercises the API.

Never write code against an API from memory alone. If docs and installed types disagree, the
installed types win (they're what will run).

## Packages to check (as of the design)

| Area | Packages |
|---|---|
| Runtime | `bun` (`bun upgrade`), `@types/bun` |
| Core | `elysia`, `@elysiajs/eden`, `@elysiajs/openapi`, `@sinclair/typebox` (via Elysia) |
| Data | `drizzle-orm`, `drizzle-kit`, `drizzle-typebox` (or Drizzle's built-in schema helpers if they replaced it) |
| Auth | `better-auth`, `jose` (JWT) |
| Validation alt | `zod` (v4+) |
| Queue | `pg-boss`, `bullmq` |
| Mail | `resend`, `@react-email/components` |
| Storage | Bun S3 client (built in) |
| Errors | `@sentry/bun` (check name) |
| Tooling | `typescript`, `@biomejs/biome`, `@changesets/cli`, docs generator (see temenos-docs) |

If a package has been renamed, deprecated or replaced (e.g. a plugin merged into the main
library), follow the maintainers' recommendation, record an ADR, and update DESIGN.md
references with the user's approval.

## Packages behind the plugins (ongoing)

- `.github/workflows/upstream.yml` tries the newest version of each one weekly and keeps one GitHub
  issue: what fails, and which majors pass but are not allowed yet.
- To allow a new major: `bun scripts/upstream.ts check <package> <version>` must pass, then widen the
  peer range, the table in `docs/guides/upgrading.md` and, if new apps should get it, `tmn add`.
- A major the plugin cannot support yet goes in `HELD` in `scripts/upstream.ts`, with the reason.

## Elysia upgrades (ongoing)

- CI runs weekly against `elysia@latest` and `elysia@next`.
- On a break: fix only inside `src/elysia/`; if impossible, ADR + user approval.
- Widen or bump the `elysia` peer range only after the full gate suite passes.
