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

## 2026-12-10, after the validation fix (ADR-030 fix 2)

Same method as the wrk section above (`bench/wrk.sh`, server on core 0, `wrk -t4 -c64` on 2-7,
best of 2 rounds × 3 s), after `validationDefaults`' error handler stopped rest-spreading the
context into a call.

| Layer | rps | µs/request | Added | Was |
|---|---|---|---|---|
| plain Elysia | 219.6k | 4.55 | — | — |
| + request context | 176.7k | 5.66 | +1.11 | +1.18 |
| + timeout | 165.6k | 6.04 | +0.38 | +0.25 |
| + response defaults | 163.2k | 6.13 | +0.09 | +0.07 |
| + validation defaults | 154.1k | 6.49 | **+0.36** | **+1.75** |
| + user resolution | 140.6k | 7.11 | +0.62 | +0.11 |
| + error handler | 139.4k | 7.17 | +0.06 | +0.03 |
| + request logging | 119.6k | 8.36 | +1.19 | +1.27 |
| full `createApp()` + `routes()` | 118.0k | 8.47 | +0.11 | +0.47 |

**Total over plain Elysia: 3.92 µs** (was 4.7–5.1). The validation layer fell from **+1.75 to
+0.36 µs** — the predicted ~0.7–0.9 µs. In-process (`bench/layers.ts`) the same layer went from
+1.10 to +0.14 µs.

Run-to-run variance on this box is a few tenths of a µs per layer (the user-resolution row moved
from +0.11 to +0.62 between runs with no code change in it), so read individual rows as indicative
and the total as the number that matters. Budget is < 10 µs (DESIGN §26.5).

## 2026-12-12, the full app as it ships at the end of Phase 5 (in process)

`bench/full.ts`: plain Elysia against `createApp()` with everything built in Phases 1 to 5 (request
context, validation and response defaults, error handler, logging, security headers, CSRF, body limit,
rate limit, idempotency on POST, `/health` and `/ready`). Same two routes as above, called through
`app.handle` (no socket), one fresh process per variant pinned to core 0, best of 5 × 20 000 calls,
logger silent. Empty handlers.

| Variant | GET µs | over plain | POST (validated) µs | over plain |
|---|---|---|---|---|
| plain Elysia | 1.1 to 1.7 | — | 3.3 to 3.6 | — |
| `createApp()`, rate limit off | 8.9 | +7.5 | 12.5 | +9.2 |
| + security headers off | 8.1 | +6.1 | 11.9 | +8.5 |
| + csrf off | 10.0 | +8.9 | 12.2 | +8.8 |
| + `/health`, `/ready` off | 8.1 | +6.9 | 12.0 | +8.6 |
| rate limit on (memory counter) | 9.1 | +7.4 | 13.3 | +9.6 |
| + `/metrics` on | 9.3 | +8.1 | 13.6 | +9.9 |

What this says:
- The full app costs about **7 to 8 µs on GET and 9 to 10 µs on a validated POST** over plain Elysia, in
  process. The Phase 1 layers (`bench/layers.ts`, same method, run today on the same box) are +5.3 µs GET and
  +6.3 µs POST, so what Phases 3 to 5 added is about 2 µs on GET (body limit, registry binding) and
  about 3 µs on POST (which also pays the idempotency check).
- Turning single features off (headers, CSRF, ops routes) moves the figure by less than the run-to-run noise
  of about ±1 µs. No single feature stands out; the cost is spread over the hooks.
- Rate limiting with the memory counter and metrics add under 1 µs each. With Redis the rate limit adds one
  network round trip per request (not measured here).
- A first run that kept all variants in one process looked far worse (up to +30 µs, and slower with
  features switched off). That was garbage from earlier apps in the same heap, not the framework; hence one
  process per variant.

**Not re-measured:** the socket figure with `wrk`. `wrk` is not installed on this machine and building it was
not done in this pass. The socket figure for the full app is still the 2026-12-10 one (+3.9 µs, `bench/wrk.sh`),
before Phases 3 to 5, so quote it as "about 4 µs at the end of Phase 2". The in-process difference between
Phase 1 and now (about +2 to 3 µs) is the best estimate of what to add: **about 6 to 7 µs over plain Elysia on an empty
handler, inside the < 10 µs budget (DESIGN §26.5)**. Re-run `bench/wrk.sh` once `wrk` is available.

## 2026-12-12, a database-backed app against the same app in plain Elysia

`bench/app-bench.sh` (`app-server.ts`, `app-load.ts`): a books table on Postgres (1000 rows), three routes
(`GET /books/:id`, `GET /books?page=` with a count, `POST /books` in a transaction), validated params,
query, body and response. The Temenos side is `createApp()` with every default on (logging silent, docs
off, the rate limit counted but set to 1e9); the plain side is Elysia with the same schemas and the same
Drizzle queries and **none of the rest** (no request id, security headers, CSRF check, rate limit, body
limit, error mapping, idempotency or request context), so this is the framework cost, not like for like in
features. Server pinned to core 0, Bun load generator on cores 2-7 (`wrk` could not be built here; at
these rates, 1k to 7k requests per second, the generator is not the limit), 32 connections, 4 s rounds,
Postgres in Docker on the same box, load average about 3. Every response checked to be 2xx.

| Route | Plain Elysia | Temenos | Temenos / plain | Extra per request |
|---|---|---|---|---|
| `GET /books/:id` (one query) | 6.7k rps (p50 4.6 ms) | 5.1k rps (p50 6.1 ms) | **76 %** | about 45 µs |
| `GET /books?page=` (two queries) | 2.85k rps (p50 11.0 ms) | 2.4k to 2.45k rps (p50 13.0 ms) | **85 %** | about 55 µs |
| `POST /books` (transaction) | 0.4k to 1.9k rps | 0.4k to 1.6k rps | not measurable | Postgres commit time dominates and varies 4x between rounds |

- `database()` costs nothing: the same Temenos app with handlers on the unwrapped Drizzle client served
  the same 5.1k rps.
- Switching rate limit, security headers and CSRF off took the GET from 5.1k to 5.6k rps (84 % of plain);
  the rate limit counter is the largest of the three (about +0.3k rps).
- In process (`bench/awaits.ts`, `bench/full.ts`, one process per variant), the full app costs about
  +16 µs GET and +19 µs POST over plain Elysia **today**, against +7.5 and +9.2 µs recorded earlier the same
  day. The commit that recorded those figures (`62c20c6`) measures the same as the current code on this box
  now, so this is the machine (busier or slower), not a regression. Compare numbers only from one session.
- Cost grows a little with the awaits in a handler (about 0.3 µs each over plain), which a real query has
  several of, but that does not explain 45 to 55 µs over a socket. **Not explained:** the rest, probably the
  request context staying alive across real I/O waits; to find it, profile the GET with `bun --cpu-prof`.
- Elysia 1.4.32 on Bun 1.4.5 throws `Attempting to change configurable attribute of unconfigurable property`
  for a path parameter declared `t.Numeric()` when the route is reached over the socket with a database
  handler, in plain Elysia as well; the benchmark declares the id `t.String()` and converts it. Not
  investigated further.

### Where the database-backed GET spends its CPU (Bun `--cpu-prof`, `bench/profile-owners.ts`)

Temenos server under the same load as above, native frames charged to the scripted code that called them.
Profiling slows the server (2.9k rps), so read the shares, not the rates.

| Owner | Share of CPU |
|---|---|
| Drizzle (query building, mapping) | about 38 % |
| Bun runtime, SQL client, streams | about 24 % |
| **Temenos layers (all)** | **about 19 %** |
| Elysia | about 6 % |

Inside the Temenos 19 %: request timeout 4.2 %, rate limit 3.9 % (2.1 of it the native `requestIP` call),
request logging 2.6 %, request context 1.8 %, security headers 1.6 %, validation 1.2 %, idempotency 1.2 %,
auth 1.1 %, body limit 0.8 %. That matches the 24 % lower throughput. Drizzle's own query building costs about
twice what the whole framework does, so the plain app is not "free" either.

**The timeout layer is not the lever the profile suggested (tried and reverted).** The profile put 4.2 % on
`timeout.ts`, which arms a `setTimeout`, a wrapper promise and a `clearTimeout` for every async request. A shared
timer (one `Set` of in-flight requests on the default deadline, one timer for the oldest) was built and tested,
and it was **slower**: 15.1 against 17.4 µs per request in process with 32 in flight (`bench/timeout-cost.ts`),
25.4 against 22.3 µs with one, and about 8 % fewer requests per second over the socket (4.5k against 4.9k).
Bun's per-request timers are cheaper than adding to and deleting from a `Set`; what the profile charged to the
file is mostly the wrapper promise and the `WeakMap` entry, which a shared timer does not remove. The code
stays as it was. A profile's share for a file is a place to look, not a prediction of what removing it saves.

## 2026-12-14, `wrk` re-run of the full app, and a faster request path

`wrk` 4.2.0 built from source into `/tmp`. A different box from the sections above: **4 cores**, Bun 1.4.4,
Elysia 1.4.32. Server on core 0, `wrk -t3 -c64` on cores 1-3 (`SERVER_CPUS=0 WRK_CPUS=1-3 WRK_THREADS=3
bench/wrk.sh`). Variants interleaved, best of 3 rounds × 5 s. Same empty routes as `bench/layer-server.ts`.
"Before" is `main` at `59b7d90`; "after" is this change. With three cores for `wrk` the generator is
close to its limit on plain Elysia, so the plain figure is a floor, and run-to-run noise is about ±10 %.

| App | GET rps (µs) before | GET rps (µs) after | POST rps (µs) before | POST rps (µs) after |
|---|---|---|---|---|
| plain Elysia | 146.5k (6.8) | — | 77.7k (12.9) | — |
| `createApp()` defaults, logs off | 42.6k (23.5) | **48.7k (20.5)** | 34.9k (28.7) | **41.1k (24.4)** |
| `createApp()` defaults, `info` logs to `/dev/null` | 35.6k (28.1) | **40.1k (24.9)** | 29.6k (33.7) | **32.0k (31.2)** |
| minimal: rate limit, headers, CSRF, ops routes off | 56.5k (17.7) | 56.8k (17.6) | 41.4k (24.2) | 45.1k (22.2) |

What this says:
- **The full app costs about 14 µs per request over plain Elysia on an empty GET over a socket**, not the
  "about 6 to 7 µs" estimated on 2026-12-12 from in-process numbers. In-process figures understate the
  socket cost, and `bench/full.ts` never ran the `onAfterResponse` hooks inside its timed loop (Elysia runs
  them from `setImmediate`), so request logging was not measured at all. Both benches now yield to the
  event loop every 32 requests.
- **Request logging at `info` costs about 4 µs per request** (JSON line, redaction, one `stdout` write per
  line). Every benchmark before this one ran with logs off, which a production app does not.
- The always-on layers (request context, timeout, validation and response defaults, user resolution, error
  mapping, idempotency check) are about 11 µs of the 14; the switchable defaults (rate limit, security
  headers, CSRF) about 3 µs. Over budget (< 10 µs, DESIGN §26.5) on an empty handler.
- `security.rateLimit` must be raised for a load test: at the default 300 a minute, `full` answered 429
  within a second, which `bench/wrk.sh` reports as `0 broken`. `bench/layer-server.ts` now sets 1e9 an hour.

Fixed in this pass (no behaviour change, all tests pass): the auth `derive` and the idempotency
`onBeforeHandle`/`onAfterResponse` hooks were `async` functions, building a promise for every request; they
now return at once when there is no provider or no `Idempotency-Key`. The logger and the plugin registry are
kept on the request context under private symbols instead of a `WeakMap` entry per request. Request logs work
out the hidden route parameters once per route, `redact()` splits the configured paths once per list,
`scrubSecrets()` runs its row-value regexes only when the marker text is present, and the app logger (no
bindings) skips redacting an empty object. Security headers are copied with one `Object.assign`. The
timeout's `wrap` no longer builds a rest array per request. In `@temenosjs/redis` and `@temenosjs/memcached`,
each command's timeout timer was never cleared, so every cache command (and so every rate-limited request
with Redis) kept a timer alive for the full timeout; it is now cleared when the command answers.

Measured but not changed: a valid HS256 bearer token through `@temenosjs/jwt` adds about 7 µs per request
(in process), because the token is verified on every request.

## 2026-12-14 (evening), second round: log writes, the async request path, JWT

Same 4-core box and method as the section above (`wrk -t3 -c64` on cores 1-3, server on core 0, Bun 1.4.4),
but **noisier** (plain Elysia reached 89k to 93k rps against 146k earlier), so compare rows within this
section only. Variants interleaved, best of 4 rounds × 5 s. "Before" is `main` at `0c250b7`. The server's
standard output now goes **into a pipe** (`| cat >/dev/null`), the way a container's log collector reads
it; every earlier section sent it to `/dev/null`, where a write costs almost nothing and so hid the
cost of writing a line.

| App | GET rps (µs) before | GET rps (µs) after | POST rps (µs) before | POST rps (µs) after |
|---|---|---|---|---|
| `createApp()` defaults, logs off | 36.2k (27.6) | **38.0k (26.3)** | 26.1k (38.2) | **29.2k (34.2)** |
| `createApp()` defaults, `info` logs into a pipe | 21.3k to 22.1k (45 to 47) | **32.4k to 36.5k (27 to 31)** | 18.9k (53.0) | **25.1k (39.8)** |

What changed and what each is worth:
- **Log writes** (the largest). One `process.stdout.write` per line into a pipe cost about 5 µs
  (`bench`-style loop of 200 000 `logger.info` calls into `| cat`: 6.5 µs a line before, 2.3 after,
  of which about 1.5 is building and redacting the line). Lines are now collected for one turn of the
  event loop and written with one `writeSync` to fd 1; a full pipe (EAGAIN, Bun keeps fd 1
  non-blocking) keeps the rest and retries 2 ms later; an `error` line flushes at once; at `exit` what
  is left is written synchronously. The old logger lost about half of 1000 lines at `process.exit`
  with a slow reader (Bun writes only what the pipe takes at exit); the new one loses none
  (`test/buffered-logs.test.ts`). Off under `NODE_ENV=test`; a replaced `process.stdout.write` (a
  test spy) is still called.
- **The async request path.** Elysia decides whether a hook is async by reading its source: any
  `return f(` or `=> f(`, even inside a callback the hook only creates, counts. The request-logging
  `onRequest` hook matched (its timeout callback), which made Elysia's outer handler `async` for every
  request. It is now marked synchronous (`src/elysia/sync-hook.ts`, Elysia's own cached `isAsync`
  field). A plugin's start hook no longer builds a promise per request once the plugin has started.
  Worth about 1 µs; within the noise on its own.
- **Not done: a fully synchronous path.** With every hook marked synchronous (a measurement hack, not
  safe) the app gained about 7 % in one run and nothing in another. The hooks that keep the handler async
  (auth, rate limit with a shared counter, idempotency, test transactions) are async only in some apps
  or for some requests, and Elysia compiles a route *before* the first request's `onRequest` hooks
  start the plugins, so it cannot know whether an auth provider will exist. Marking them synchronous
  would silently skip `await` on a real promise. Left as it is.
- **`@temenosjs/jwt`.** In process (`app.handle`, one process per variant, best of 3 runs): a request
  with a valid HS256 token went from 26 to 31 µs to 9 to 13 µs. The HS256 key is imported as a
  `CryptoKey` once (jose re-imported raw bytes on every verify: about 3 µs) and a verified token is
  trusted for 30 s or until its `exp` (the signature check is about 13 µs). Only tokens that passed
  every check are kept, at most 10 000, and the claims are copied per request. For a JWKS the 30 s is
  inside jose's own 10-minute key-set cache, so a removed key is honoured no longer than before.

Found on the way: `plugins/drizzle/test/sqlite.test.ts` (libsql file) depended on a microtask the old
plugin start hook gave every request. On a local SQLite file a plain write fails with `SQLITE_BUSY` while
another transaction is open (documented in the plugin), so the delivery of one request's event could not
mark it delivered once the next request opened its transaction; the relay retries it later. The test now
waits for the delivery before the next request.
