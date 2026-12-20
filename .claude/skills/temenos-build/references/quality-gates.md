# Quality gates

All must pass before a task is ticked in PROGRESS.md. Add them as root scripts:

```bash
bun run typecheck     # tsc --noEmit across workspaces
bun run lint          # biome check
bun test              # unit + e2e (needs docker compose up)
bun run test:ci       # CI: bun test + fails on a skip not in scripts/allowed-skips.json
bun run audit         # bun audit: runtime deps clean, dev-only advisories only if listed with a reason
bun run test:types    # type tests
bun run build         # all packages
bun run api:check     # public API equals api/*.api.md (ADR-095); `bun run api:update` to accept a change
bun run pack:check    # npm pack --dry-run per package: only dist/ + README + LICENSE
```

## Kinds of tests

**Behavior tests** (`bun:test`): every public function and every default in DESIGN.md has a test
that would fail if the behavior changed. Name tests after behavior:
`it('returns 409 ALREADY_BORROWED when the unique constraint is violated')`.

**Type tests** (`test/types/*.test.ts`): what users see in their editor. Use `expectTypeOf` from
`bun:test` if available in the installed Bun version, otherwise `tsd`-style `// @ts-expect-error`
checks compiled by `tsc`. Required for:
- Eden client types through `routes()`, `resource()`, plugins (no `any` anywhere)
- `user` type in handlers (non-null when not public)
- `error.value.code` unions
- `env` inferred types
- `definePlugin` options typing
- the public export list snapshot

**OpenAPI snapshots**: `test/snapshots/*.json` for the example apps. A diff must be intentional.

**Contract tests**: every provider plugin runs the shared suite for its contract.

**Fixture e2e**: small apps defined inside the test suite exercise each feature end to end on
real Postgres/Redis. No example or reference apps exist in the repo.

## Coverage

Aim for > 90% lines in `packages/temenos/src` excluding `cli/templates`. Coverage is a signal,
not the goal: every DESIGN.md default must have a test regardless of the percentage.

## Performance (from Phase 1 on, recorded in design/BENCHMARKS.md)

- Hello-world and a validated POST route: Temenos vs plain Elysia, same machine, with
  `bench/wrk.sh` (an external load generator; a Bun-based one becomes the bottleneck and makes
  Temenos look slower than it is — see design/BENCHMARKS.md).
- Budget: **< 10 µs per request over plain Elysia** with all defaults on, on an empty handler
  (DESIGN §26.5, ADR-029). Not a percentage: the cost is fixed, so a percentage only says how slow
  the handler is.
- Re-run on every phase exit; investigate a regression of more than 1 µs.

## Production checklist (Phase 5 exit, on a fixture app)

- [ ] Secrets never appear in logs (test with a log capture)
- [ ] PII fields redacted in logs and error reports
- [ ] 500 responses never contain stack traces in production mode
- [ ] Security headers present; CORS refuses unknown origins
- [ ] CSRF blocks cross-origin cookie POSTs
- [ ] Rate limits work across two instances with Redis
- [ ] Cron runs once with two instances
- [ ] Graceful shutdown finishes in-flight requests
- [ ] `/ready` fails when Postgres is down
- [ ] Webhook signature verification rejects forged and replayed requests
- [ ] Idempotency key prevents duplicate orders
- [ ] Upload rejects a renamed executable; files private by default
- [ ] Binary build (`tmn build --binary`) starts and serves requests

## AI kit evaluation (Phase 7 exit, repeat before each minor release)

1. Fresh empty folder, latest `temenos` packed locally (`npm pack`) or from the `next` tag.
2. Give the agent only this description and the instruction to use the Temenos AI kit:
   > "Build a library API: members, books, loans. Members borrow up to 3 books for 14 days;
   > late returns create a fine. Admins manage books; members see only their own loans.
   > Email a reminder 2 days before the due date. Postgres, Better Auth, Resend."
3. Acceptance tests (kept in `packages/temenos/ai/eval/acceptance.test.ts`, run against the
   agent's app): auth + roles, borrow limit error code, due-date reminder job scheduled, fines,
   ownership 403s, OpenAPI present, `tmn doctor` clean, `bun test` green.
4. Run with at least two different agents (e.g. Claude Code and OpenAI Codex). Record results in
   `design/AI-EVAL.md`: pass/fail per check, where the agent went wrong, which skill text caused it.
5. Fix the skills/AGENTS.md (not the framework) unless the failure shows a real API problem.

The eval app is a throwaway check, deleted after each run — not a reference app.
