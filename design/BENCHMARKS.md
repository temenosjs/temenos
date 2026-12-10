# Benchmarks

Scripts live in `packages/temenos/bench/`. Machine: 8-core Linux box shared with other work, Bun 1.4.5,
Elysia 1.4.32. Server pinned to core 0 (`taskset -c 0`), load generator on cores 2-7. Numbers are
for **empty handlers**, the worst case for relative overhead.

## 2026-12-09, Phase 1 exit (all `createApp()` defaults on, docs off, logger silent)

> **Superseded — do not quote these numbers.** The load generator was the bottleneck; see the wrk
> section below. The real cost is about 5 µs per request, not 23 µs.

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

## 2026-12-10, re-measured with wrk (ADR-029)

`wrk` 4.2.0, built from source into a scratch directory (nothing installed system-wide). Server
pinned to core 0, `wrk -t4 -c64` on cores 2-7, best of 2 rounds × 3 s. Same box as above, **not
quiet** (load average about 2 on 12 cores). `bench/wrk.sh` + `bench/layer-server.ts`; each layer is
served over a real socket, one Temenos layer added at a time, ending at the full `createApp()`.

**Empty handlers, GET `/hello/:id`:**

| Layer | rps | µs/request | Added by this layer |
|---|---|---|---|
| plain Elysia | 214.9k | 4.65 | — |
| + request context | 171.4k | 5.83 | **+1.18** |
| + timeout | 164.4k | 6.08 | +0.25 |
| + response defaults | 162.6k | 6.15 | +0.07 |
| + validation defaults | 126.6k | 7.90 | **+1.75** |
| + user resolution | 124.8k | 8.01 | +0.11 |
| + error handler | 124.4k | 8.04 | +0.03 |
| + request logging | 107.4k | 9.31 | **+1.27** |
| full `createApp()` + `routes()` | 102.2k | 9.78 | +0.47 |

**POST `/v` (validated body and response):** plain 150.0k (6.67 µs) → full 83.2k (12.03 µs),
**+5.36 µs**. Same shape: validation +1.51, logging +1.71, context +0.86.

Repeat of the headline GET figure (best of 3 rounds × 5 s): plain 215.7k, full 107.2k, **+4.69 µs**.

### The 23 µs figure above was wrong

The Phase 1 number came from `bench/load.ts`, a Bun load generator that **was itself the
bottleneck**: it capped plain Elysia at 72–78k rps, where `wrk` sustains 215k from the same server.
Plain was therefore measuring the generator, not the server, while Temenos at 26k was genuinely
server-bound — so the difference folded the generator's own cost into Temenos's. Real cost over
plain Elysia on an empty handler is about **5 µs per request**, not 23 µs.

Use `bench/wrk.sh` for any figure that gets quoted. `bench/load.ts` and `bench/socket.sh` are kept
for quick relative checks only.

### Where the 5 µs is

Three layers are 80 % of it: **validation defaults** (1.75), **request logging** (1.27) and the
**request context** (1.18). The four features an app may not use at all — timeout, response
defaults, user resolution, error handler — cost **0.46 µs combined**. That is the measurement
ADR-029 turns on: there is little to win by not installing a hook, and the remaining cost is work
the bodies do for features that are nearly always on.
