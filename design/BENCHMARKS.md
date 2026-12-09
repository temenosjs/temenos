# Benchmarks

Scripts live in `packages/temenos/bench/`. Machine: 8-core Linux box shared with other work, Bun 1.4.5,
Elysia 1.4.32. Server pinned to core 0 (`taskset -c 0`), load generator on cores 2-7. Numbers are
for **empty handlers**, the worst case for relative overhead.

## 2026-12-09, Phase 1 exit (all `createApp()` defaults on, docs off, logger silent)

Over a socket (`bench/socket.sh`, 64 connections, 5 rounds, requests per second, range of 5):

| Route | Plain Elysia | Temenos | Cost per request |
|---|---|---|---|
| `GET /hello/:id` | 72k to 78k | 24k to 28k | about 23 µs |
| `POST /v` (validated body and response) | 38k to 40k | 18k to 21k | about 23 µs |

In-process (`bench/layers.ts`, `app.handle`, best of 5, GET, thousands of rps), layers added one by one:
plain 830, + request context 430, + timeout 400, + response defaults 400, + validation defaults 196,
+ user resolution 179, + error handler 175, + request logging 83.

Findings:
- The Phase 1 target "< 3 % for the request context" is **not met for an empty handler**: the
  context alone is about −45 % on a hello-world GET in-process. The cost is fixed (microseconds), so
  it is below 3 % only when the handler itself takes more than about 0.8 ms (any handler that touches a
  database). Treat as a known cost, not a regression.
- Each global Elysia hook (`onTransform`, `onAfterResponse`, `wrap`, `derive`) costs a few µs; the
  biggest are request logging (two hooks) and the validation hook.
- Fixed in this pass: the validation hook scanned every route on every request (now cached per
  route) and logging parsed the URL with `new URL` (now sliced).
- Ideas if it matters later: merge the logging and context hooks into one `onRequest`/`wrap`; skip
  the validation hook for routes without string schemas (needs route-time registration, not a global hook);
  measure with wrk/oha on a quiet machine (not installed here).
