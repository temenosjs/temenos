# Benchmarks

Not published. The same API on plain Bun, plain Elysia and Temenos JS (`apps/`), and on Express, Fastify,
Hono, Koa and NestJS (`frameworks/`), loaded with `wrk`. The results are on the docs page
`docs/guides/benchmarks.md`.

| Suite | Measures |
|---|---|
| `basics` | Five routes with nothing else on: what the defaults cost |
| `parts` | `createApp()` put together one part at a time: where that cost is |
| `production` | Login, Redis rate limit, metrics, logs, Postgres and cache; the plain variants have them written by hand (`apps/production/by-hand.ts`) |

```sh
docker compose up -d --wait postgres redis    # or DATABASE_URL=... REDIS_URL=...
bun run bench                                 # from the repository root: a quick look, about 15 minutes
bun run bench --suite=production --only=book --variants=temenos,express --rounds=3
bun run bench --node=/path/to/node             # another Node.js than the one on the PATH
bun run bench --write                         # the full run, about 70 minutes: saves results/ and the docs page
bun tools/benchmarks/report.ts                # the page again, from the saved results
```

Needs Linux, three cores or more, Node.js, `wrk` and `taskset`. Nothing else should run on the machine. The
sentences on the page quote numbers too: read them again after a `--write`.

- The server is pinned to core 0; `wrk` and the runner use the others. A line where the core is far
  below 100% did not measure the server.
- Each round starts every variant fresh, in a different order. The page shows medians.
- The runner stops when a variant's answer differs from the others, or when any request fails.
- The log goes into a pipe, as in production; `/dev/null` would hide its cost.
- The tables `benchmark_books` and `benchmark_loans` are created for the run and dropped after it.
- A new process is loaded for eight seconds before anything is measured: Node keeps getting faster for
  about that long.

## The other frameworks

`frameworks/` is not a workspace. It has its own `package.json` with exact versions and its own lockfile,
so its packages stay out of the repository's; the runner installs and compiles it. Keep it fair:

- The newest stable version of each, on the runtime most people use it with, in production mode.
- The packages most people use with it for login, limits, headers, logs and metrics, set up as their
  documentation says. Where a setting makes one faster without changing what it does, use it.
- The same routes, queries and answers. The runner checks the answers.
- A framework that is faster than Temenos JS is shown the same way as one that is slower.

`tools/load` holds the load tests of a whole app; `packages/temenos/bench` has older scripts for work on
the framework itself.
