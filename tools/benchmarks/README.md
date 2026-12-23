# Benchmarks

Not published. The same five routes on plain Bun, plain Elysia and Temenos (`apps/`), loaded with
`wrk`. The results are on the docs page `docs/guides/benchmarks.md`.

```sh
docker compose up -d --wait postgres      # or DATABASE_URL=postgres://...
bun run bench                             # from the repository root: a quick look, about a minute
bun run bench --only=book --rounds=3      # some routes: hello, member, loan, book, books
bun run bench --write                     # full run, about 7 minutes: saves results/latest.json and the docs page
```

Needs Linux, three cores or more, `wrk` and `taskset`. Nothing else should run on the machine.

- The server is pinned to core 0; `wrk` and the runner use the others. A line where the core is far
  below 100% did not measure the server.
- Each round starts every variant fresh, in a different order. The page shows medians.
- The runner stops when a variant's answer differs from the others, or when any request fails.
- The log goes into a pipe, as in production; `/dev/null` would hide its cost.
- The table `benchmark_books` is created for the run and dropped after it.
- Only plain Bun and plain Elysia are compared (AGENTS.md, ADR-193).

`tools/load` holds the load tests of a whole app; `packages/temenos/bench` measures one layer at a time.
