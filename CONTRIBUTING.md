# Contributing to Temenos JS

Thanks for helping. Temenos JS is an opinionated backend framework for Bun + Elysia. This file covers
how to get a change from your fork into `main`.

## How changes land

- Nobody pushes to `main` directly, maintainers included. Every change arrives as a pull request.
- Fork the repository, create a branch, push it to your fork and open a pull request against `main`.
- CI (`gates`, `docs`, `e2e` and `k8s`) must pass before a pull request can merge. On your first pull
  request a maintainer may have to start CI for you.
- A maintainer reviews every contribution, and only maintainers can merge. Resolve every review
  conversation before the merge.
- Pull requests are squash-merged, so `main` keeps one commit per pull request. The pull request
  title becomes the commit message: write it as a short summary of the change.
- For a large change or anything that touches the public API, open an issue first so we can agree on
  the approach before you write the code.

## Set up

You need Bun 1.2 or newer and Docker.

```sh
bun install
docker compose up -d   # Postgres, Redis and the other services the tests use
```

## Before you open a pull request

Run the same gates as CI:

```sh
bun run typecheck
bun run lint          # `bun run format` fixes most findings
bun test
bun run test:types
bun run build
bun run audit         # known advisories: none at run time, dev-only ones listed in scripts/audit-allowed.json
```

A test whose service is not running skips with a warning locally; CI starts every service and runs
`bun run test:ci`, which fails on any skipped test that `scripts/allowed-skips.json` does not list
(with the reason). Declare a test only where it applies instead of skipping it.

If your change affects a published package, add a changeset:

```sh
bun run changeset
```

## Project rules

- The design in `design/DESIGN.md` is the source of truth. The public API is listed in its §3;
  changing it needs a decision record (`design/DECISIONS.md`) and the maintainer's approval.
- `api/*.api.md` is the exact public API of every published entry point. CI runs `bun run api:check`
  after `bun run build` and fails when the API changed; if the change is intended, run
  `bun run api:update` and commit `api/` with it, so the reviewer sees the change.
- Only `packages/temenos/src/elysia/` touches Elysia internals.
- No DI containers, decorators or inject lists.
- Keep `packages/temenos/ai/` (the AI kit shipped to users) in sync with any API change.
- Examples, fixtures and docs use a library domain: books, members, loans, fines.
- Docs and code never mention or compare with other frameworks, except in the public benchmarks
  (`docs/guides/benchmarks.md`, `tools/benchmarks`).
- Behaviour is proven with tests; new features come with test fixtures, not example apps.

`AGENTS.md` repeats these rules for coding agents.

## Reporting a security issue

Please do not open a public issue. See [SECURITY.md](SECURITY.md).
