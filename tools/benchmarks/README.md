# Benchmarks

Not published. The same API on plain Bun, plain Elysia and Temenos JS (`apps/`), loaded with `wrk`. The
results are on the docs page `docs/guides/benchmarks.md`.

| Suite | Measures |
|---|---|
| `basics` | Five routes with nothing else on: what the defaults cost |
| `parts` | `createApp()` put together one part at a time: where that cost is |
| `production` | Login, Redis rate limit, metrics, logs, Postgres and cache; the plain variants have them written by hand (`apps/production/by-hand.ts`) |

```sh
docker compose up -d --wait postgres redis    # or DATABASE_URL=... REDIS_URL=...
bun run bench                                 # from the repository root: a quick look, about 3 minutes
bun run bench --suite=production --only=book --rounds=3
bun run bench --write                         # the full run, about 20 minutes: saves results/ and the docs page
bun tools/benchmarks/report.ts                # the page again, from the saved results
```

Needs Linux, three cores or more, `wrk` and `taskset`. Nothing else should run on the machine. The
sentences on the page quote numbers too: read them again after a `--write`.

- The server is pinned to core 0; `wrk` and the runner use the others. A line where the core is far
  below 100% did not measure the server.
- Each round starts every variant fresh, in a different order. The page shows medians.
- The runner stops when a variant's answer differs from the others, or when any request fails.
- The log goes into a pipe, as in production; `/dev/null` would hide its cost.
- The tables `benchmark_books` and `benchmark_loans` are created for the run and dropped after it.
- Only plain Bun and plain Elysia are compared (AGENTS.md, ADR-194).

`tools/load` holds the load tests of a whole app; `packages/temenos/bench` has older scripts for work on
the framework itself.
