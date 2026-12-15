# Microservices M0 — spike results

> Research for `design/MICROSERVICES.md` §18 M0, run early (2026-12-14) at the owner's request,
> as research only: no framework code changed, nothing published. The four §19 owner decisions
> were open then. Each spike has an ADR (ADR-097 to ADR-103) in `design/DECISIONS.md`. **Update
> 2026-12-15:** the owner accepted all seven ADRs and answered §19 (NATS first, gateway later,
> Compose only in M7, default numbers kept). `ErrorBody` and `SpanOptions.headers` shipped early.

**Setup.** One 4-core cloud container (not the dedicated benchmark box), Bun 1.4.4, TypeScript
7.0.2, Elysia 1.4.32, Eden 1.4.9, Postgres 17.12 and NATS 2.15.3 in Docker on the same machine,
`@nats-io/jetstream` 3.5.0, pg-boss 12.42.0, postgres (postgres.js) 4.3.0, OpenTelemetry API
1.10 / SDK 3.1. Every number below comes from the scripts in `spikes/ms-*`; their output is in
each folder's `RESULTS.txt`. Absolute numbers on this machine are noisy (about ±10%); the ratios
are what matter.

**Result.** Every `[VERIFY]` in MICROSERVICES.md is answered. Nothing found blocks the design.
Six findings change it, listed in the summary table; three need the owner's approval because they
touch the public API (`ErrorBody` export, `SpanOptions.headers`, saga step context).

| # | Spike | Answer | Changes to the design |
|---|---|---|---|
| 1 | Eden types across workspace packages | Works, exact types including error codes, 0.2 s for 3 services | Export `ErrorBody` (needed for `.d.ts`); a chain of more than about 80 `.use()` calls fails type-checking, so big apps group modules |
| 2 | NATS JetStream vs the Broker contract | Every contract member maps; 20/20 checks pass | Retries are ours (`nak(delay)`), not the consumer `backoff`; per-key order needs subject partitions; NATS server 2.12 or newer |
| 3 | Postgres broker throughput | Our own table broker: 4,900 deliveries/s unbatched, 43,000/s batched, p99 17 ms at 1,000 events/s. pg-boss pub/sub: 820/s | Build `broker-postgres` on its own tables, not on pg-boss |
| 4 | Outbox relay | LISTEN/NOTIFY: p50 2 ms. Polling every 100 ms: p50 57 ms. Nothing lost during a broker outage | NOTIFY plus a slow poll as backstop; the message id is the de-duplication key; one active relay per service for ordering |
| 5 | Trace context on Bun | One trace across HTTP, the outbox, NATS and HTTP again | Context saved with the outbox row; the consumer needs a span with its parent taken from headers (`SpanOptions.headers`) |
| 6 | Saga persistence and resume | Resumes after SIGKILL mid-step and mid-undo; compensation and timeout work | Steps get a context with an idempotency key, because a step can run twice |
| 7 | Gateway: one typed client | Type-only composition of `App` types is exact; works at runtime behind a proxy | Prefixed shape by default; internal and ops routes must be filtered out of the type |

---

## 1. Eden types across workspace packages

**Question.** Can service A import service B's `App` type from another workspace package and get
fully typed calls, including the callee's error codes? What does it cost to type-check?

**Setup.** `spikes/ms-catalog`, `ms-members` and `ms-loans` are workspace packages
(`@spike-ms/*`), each a real Temenos app (`createApp`, `routes`, `errors`). Their `package.json`
`exports` point at `src/app.ts`. `ms-loans` imports both `App` types with `import type` and
calls them through `treaty`. `ms-loans/src/cross-service.types.ts` asserts exact types with
`Eq`/`IsAny` checks and `@ts-expect-error` lines. `ms-eden-scale/gen.ts` generates bigger
services to measure the cost.

**Evidence.**
- All assertions pass: response data is exact (not `any`), error codes are the callee's union
  (`'NOT_FOUND' | 'WITHDRAWN'` plus the framework codes for that status), wrong bodies and unknown
  routes are compile errors. Type check of the whole consumer: 0.20 s, 78k instantiations.
- Cost grows linearly with the routes consumed (`tsc --extendedDiagnostics`):

  | Callee size | Check time | Instantiations | Memory |
  |---|---|---|---|
  | 10 modules / 50 routes | 0.25 s | 344k | 109 MB |
  | 40 modules / 200 routes | 0.74 s | 1.19M | 178 MB |
  | 100 modules / 500 routes, one `.use()` chain | **TS2589 "excessively deep"** | 3.3M | 343 MB |
  | 100 modules / 500 routes, groups of 10 | 1.73 s | 2.6M | 323 MB |
  | 200 modules / 1,000 routes, groups of 10 | 3.94 s | 5.3M | 559 MB |

- The limit is about 80 `.use()` calls on one chain: 75 passes, 85 fails. It is a property of
  any Temenos app, not of cross-service calls. Grouping (`new Elysia().use(a).use(b)…` per area,
  then `.use(group)`) removes it; the `@ts-expect-error` checks in the generated consumer prove
  the grouped types are still exact.
- **Declaration emit fails.** With `declaration: true` (the repository's base config, and the
  plugin template's `tsconfig.build.json`), any exported `routes()` that uses `errors` fails with
  TS2883: *the inferred type cannot be named without a reference to `ErrorBody` from
  `temenos/dist/elysia/macros`*. `ErrorBody` is not exported from `temenos`. With one line added
  to the built `index.d.ts` (`export type { ErrorBody }`, local experiment only, rebuilt after),
  the catalog emits a 49 KB `app.d.ts` for 3 routes, and the loans service type-checks the same
  against the emitted file as against the source.

**Answer.** Works. In a workspace, a service package exports its source (`"exports":
{ ".": "./src/app.ts" }`) and other services `import type` it; no build step is needed.

**Recommendations.**
- Export the `ErrorBody` type from `temenos` (public API addition, ADR-097). Without it, no app
  or plugin that exports routes with `errors` can emit declarations (the plugin template builds
  with `declaration: true`), and a service could not publish its client types outside the
  workspace.
- `tmn new system` / `tmn gen service` write the `exports` field above.
- Document module grouping for large apps, and have `tmn doctor` warn when one chain has more
  than 60 `.use()` calls.

## 2. NATS JetStream against the Broker contract

**Question (`[VERIFY APIs]`).** Do consumer groups, ack, redelivery, ordering and DLQ in
JetStream match the planned `Broker` contract (§5)?

**Setup.** `spikes/ms-nats/src/semantics.ts`, 20 checks against a live NATS 2.15.3 server.

**Evidence** (`spikes/ms-nats/RESULTS.txt`, all PASS):
- Consumer groups: one durable pull consumer per service. Two instances of `notifications`
  split 200 messages 100/100 with no duplicates; `billing` received all 200.
- `nak(300)` redelivers after 301 ms, `deliveryCount` 1 then 2. An unacked message is
  redelivered when `ack_wait` (1 s) expires (a crashed instance).
- `max_deliver: 4` stops after exactly 4 deliveries, and the server publishes a
  `MAX_DELIVERIES` advisory with the stream sequence; copying that message to a DLQ stream works.
- **The consumer's `backoff` applies only to ack timeouts, not to `nak()`.** With `nak()` the
  redeliveries came 0–1 ms apart; with no ack they followed `backoff` [200, 400, 800] ms exactly.
  Client-side backoff (`nak(100 · 2^(n-1))`, then publish to the DLQ and `term()` on the last
  attempt) gave gaps of 102, 202 and 401 ms.
- `Nats-Msg-Id`: a second publish with the same id is flagged `duplicate` and not stored.
- Ordering: one shared consumer with 2 instances broke per-key order (8 of 160 out of order, as
  expected). A stream `subject_transform` with `{{partition(4,2)}}`, one consumer per partition
  with `max_ack_pending: 1`, kept per-key order with 0 violations; every key always landed in the
  same partition; 160 messages in 207 ms.
- `priority_policy: 'pinned_client'`: one instance received all 50 messages; when it stopped,
  the other took over after the 2 s pin timeout.
- Delayed delivery: a `Nats-Schedule: @at` message arrived 1,502 ms later (server 2.12+).
- Headers arrive unchanged (`traceparent`); `nc.rtt()` serves as `ping`.

**Answer.** Every contract member maps onto JetStream:

| Contract | JetStream |
|---|---|
| `publish(envelope)` | `js.publish(topic, data, { msgID: envelope.id, headers })`; duplicates within `duplicate_window` dropped |
| `subscribe(topic, group, handler, { prefetch })` | durable pull consumer named after the group, `filter_subject` = topic, `consume({ max_messages: prefetch })` |
| `ack` / `nack(delay)` | `msg.ack()` / `msg.nak(ms)` |
| retries | our own exponential delay through `nak(ms)`; `max_deliver` only as a safety net |
| `deadLetter` | publish to a `DLQ` stream (same id and headers), then `msg.term()`; the `MAX_DELIVERIES` advisory as a backstop |
| ordering by key | subject partitions + one consumer per partition, `max_ack_pending: 1`; `pinned_client` keeps a partition on one instance |
| capabilities | `ordering: true`, `delay: true` (scheduled messages), `retention: true` (`max_age`) |
| `ping` | `nc.rtt()` |

**Recommendations.** Minimum NATS server 2.12 (scheduled messages; pinned consumers need 2.11).
Ordering costs one serial consumer per partition, so make it opt-in per event (`ordered: true`)
and default to unordered, parallel delivery. Partition count is fixed when the stream is made.

## 3. Postgres broker throughput and latency

**Question (`[VERIFY throughput]`).** How far does a Postgres-backed broker go, and should it be
built on pg-boss?

**Setup.** `spikes/ms-pgbroker/src/bench.ts`: one event topic, 3 subscribing services, 2
instances each. *Burst*: 5,000 events from 16 concurrent publishers; time until all 15,000
deliveries are handled. *Steady*: a fixed rate for 10 s; latency from publish to handler.
Three brokers: (a) a table broker written for the spike (`brokers.ts`: a messages table, one
delivery row per subscribed group, claimed with `FOR UPDATE SKIP LOCKED` in batches of 50, woken
by `LISTEN/NOTIFY`); (b) pg-boss 12 `publish`/`subscribe` with `useListenNotify` and burst
fetching; (c) NATS JetStream as the baseline.

**Evidence** (two runs each, `RESULTS.txt`):

| Broker | Publish | Burst: deliveries/s | Steady 200/s: p50 / p99 | Steady 1,000/s: p50 / p99 |
|---|---|---|---|---|
| Table broker, one insert per event | 1,640/s | 4,900 | 2 / 5 ms | 4 / 17 ms |
| Table broker, 100 events per insert | 26,000/s | 43,000 | | |
| pg-boss 12 publish/subscribe | 274/s | 823 | 8 / 21 ms | not reachable (publish tops out near 275/s) |
| NATS JetStream | 14,600/s | 42,500 | 1 / 2 ms | 0 / 2 ms |

**Answer.** A table broker is enough for small systems: around 1,000 events/s with a p99 under
20 ms on this machine, and batched writes (which is what an outbox relay does) are as fast as
NATS in the burst test. pg-boss pub/sub is 6× slower to publish and 4× slower in latency,
because each `publish` looks up subscriptions and writes a job per queue.

**Recommendations.** Build `@temenosjs/broker-postgres` on its own tables (as in the spike),
not on pg-boss; pg-boss stays the `Queue` provider. Retention through a messages table
partitioned by day (drop old partitions). Not measured here, to do in M2: table bloat over hours
of churn, per-key ordering for the table broker, and LISTEN support in each Postgres driver
Temenos supports (the spike used postgres.js). Untested idea worth trying in M2: when the broker
lives in the service's own database, `emit` can insert the message rows inside the business
transaction, and no relay is needed.

## 4. Outbox relay design

**Question.** Polling or LISTEN/NOTIFY? What is the publish latency, and what happens when the
broker is down, the relay crashes, or a transaction rolls back?

**Setup.** `spikes/ms-pgbroker/src/outbox.ts`: `createLoan()` writes the business row and an
outbox row in one transaction (what `emit` inside `transaction()` will do). A relay claims pending
rows with `FOR UPDATE SKIP LOCKED` (100 at a time), publishes each to NATS with
`Nats-Msg-Id` = the row's message id, and marks them sent. 100 events/s.

**Evidence** (`RESULTS.txt`):

| Relay | Commit to broker p50 / p95 / p99 |
|---|---|
| Poll every 1 s | 556 / 994 / 1,035 ms |
| Poll every 100 ms | 58 / 105 / 109 ms |
| `pg_notify` in the transaction + LISTEN, poll every 5 s as backstop | **2 / 4 / 6 ms** |

- Rollback: 50 rolled-back transactions published nothing (NOTIFY is only delivered on commit).
- Broker paused (`docker pause`) for 3.8 s while writing continued: all 600 events reached the
  broker exactly once; the relay caught up 2.5 s after the broker came back (reconnect wait).
- Relay killed after publishing but before marking sent: it published 21 times for 20 rows;
  the broker stored 20 (de-duplicated by `Nats-Msg-Id`).
- Two relays (two instances), 8 concurrent writers, 5 keys, 2,000 events:
  - `SKIP LOCKED` only: 324 events out of per-key order at the broker.
  - One active relay (`pg_try_advisory_xact_lock`), but writers not serialized per key: 152
    out of order. Outbox ids follow insert order, not commit order.
  - One active relay and writers serialized per key (the handler updates the aggregate row,
    as real handlers do): **0 out of order**, 2,000 events in 0.93 s.

**Answer.** LISTEN/NOTIFY with a slow poll as backstop. The outbox row id (a UUID) is the
envelope id and the broker's de-duplication key, so a relay crash costs a duplicate publish that
the broker drops (and the consumer's inbox catches anything outside `duplicate_window`).

**Recommendations.** One active relay per service, through a Postgres advisory lock, with other
instances on standby. Per-key order is guaranteed only for writes the application already
serializes (the same aggregate); document that. `/ready` reports the outbox backlog. Graceful
shutdown flushes the relay. The relay needs a dedicated LISTEN connection.

## 5. Trace context through HTTP and messages on Bun

**Question (`[VERIFY]`).** Does OpenTelemetry context propagation work on Bun across HTTP and
broker messages, given that the outbox relay publishes later, outside the request?

**Setup.** `spikes/ms-otel/src/trace.ts` uses the same mechanics as `@temenosjs/opentelemetry`:
a private `AsyncLocalStorage<Context>`, the W3C propagator, `startRequest()` = extract +
`enterWith`, `span()` = `storage.run`. Three services: `loans` (HTTP), `notifications` (NATS
consumer), `members` (HTTP).

**Evidence** (`RESULTS.txt`):
- `AsyncLocalStorage` keeps the context across `await`, `setTimeout`, microtasks,
  `Promise.all`, `fetch`, `setImmediate` and event emitters on Bun.
- One trace, 5 spans, all with the caller's trace id and the right parent chain: `POST /loans`
  (server) → `publish loans.loan-created` (producer; context saved with the outbox row) → relay
  (no context) copies it into NATS headers → `process loans.loan-created` (consumer) →
  `GET members` (client) → `GET /members/:id` (server).
- **`enterWith` leaks between messages.** Called inside a plain `async` function per message
  (what a consumer loop would do), the first message's trace was still current when the second
  and third messages started, and after the loop. Wrapping each message in
  `storage.run(ROOT_CONTEXT, …)` removed the leak. HTTP requests are not affected: each request
  starts in a fresh context.

**Answer.** Works. `emit` must capture the trace into the envelope headers at call time
(`Tracing.inject` already does this) and store them with the outbox row.

**Recommendations.** The consumer side cannot use `startRequest` (it uses `enterWith`, and the
plugin's storage is private, so the framework cannot reset it). Add an optional `headers` field
to `SpanOptions`: when given, `span()` takes its parent from those headers instead of the
current context. `span()` already uses `storage.run`, so it cannot leak. This is the "optional
members on `Tracing`" item from API-REVIEW §9, ADR-101.

## 6. Saga persistence and resume after a crash

**Question.** Can an orchestrated saga (§6.3) survive restarts, compensate on failure and
timeout, and avoid doing a step's side effect twice?

**Setup.** `spikes/ms-saga/src/saga.ts`: a runner over one `sagas` table (status, next step,
results as JSON, deadline, lease owner and expiry). A step's result and the move to the next step
are saved in one statement. A lease with a heartbeat makes one process the driver; a sweeper (on
start and periodically) resumes sagas whose lease expired and compensates late ones. Steps
record side effects under a key `sagaId:step:phase`. `scenarios.ts` kills a child process with
SIGKILL at chosen points.

**Evidence** (`RESULTS.txt`, 6/6 PASS):
- Happy path with `waitFor`: the saga parks as `waiting` (no lease held), the event resumes it;
  a duplicate event is ignored.
- Failure in step 3: steps 2 and 1 are undone in reverse order.
- Timeout while waiting: the sweeper compensates; a late event is ignored.
- SIGKILL inside a step, after its side effect: another process resumed it 2 s later (the lease
  length). The step **ran twice**; the side effect happened once thanks to the key.
- SIGKILL during compensation: another process finished undoing; the undo ran twice, its effect
  once.
- Two sweepers over 20 orphaned sagas at once: each saga driven once, no step run twice.

**Answer.** Works with plain Postgres; no extra infrastructure. Steps are at-least-once, so
idempotency is the step author's job, and the framework must hand them a stable key.

**Recommendations.** In the §6.3 API, `run` and `undo` receive a context with `key`
(`sagaId:step:run|undo`); `send()` inside a step uses it as the message id so outbox and inbox
de-duplicate retries. An `undo` is retried with backoff until it succeeds and is alerted on,
never abandoned. Resume time equals the lease (default 10 s suggested). `tmn sagas` reads the
same table.

## 7. Gateway: one typed client over several services

**Question (`[VERIFY type composition across services]`).** Can the frontend get one Eden client
over all services?

**Setup.** `spikes/ms-gateway/src/system.ts` builds a type from the services' `App` types with
`import type` only (no service runtime code in the gateway):
`PrefixedSystem<{ catalog, members, loans }>` (routes under `/<service>/…`, the §8 example) and
`MergedSystem<…>` (routes merged at the root). `system.types.ts` asserts exact types;
`run.ts` starts the three services and a prefix-stripping proxy and calls them through one
client.

**Evidence.**
- Both shapes type-check exactly (data, typed error codes, body checks, unknown service is an
  error), 0.1 s.
- At runtime, `api.catalog.books.get()`, `api.loans.loans.post(…)` (201, and 409/404 with the
  loans service's own codes) and `api.members.members({ id }).standing.get()` (403 `SUSPENDED`)
  all work through the proxy (`RESULTS.txt`).
- The composed type includes every route of every service, including `/health` and future
  `internal: true` routes, which the gateway does not expose. In the merged shape, two services
  with the same top-level path would intersect silently.

**Answer.** Works, as a type-level helper plus a proxy.

**Recommendations.** Default to the prefixed shape. The helper (for example
`type Library = SystemClient<{ catalog: CatalogApp, … }>` in `temenos/services`) must drop ops
routes and `internal` routes from the type; M1 decides how `internal` routes are marked in the
type. The request id changes per hop today; propagation is M1 work.

---

## What the owner decides

The four §19 decisions are unchanged. The evidence supports the current recommendations: NATS
JetStream first (every contract member maps, 2.12+), the Postgres broker for small systems on
its own tables, the gateway later (the typed client works but needs M1's internal routes first),
Compose only in M7.

Public API items, all proposed and none built: export `ErrorBody` from `temenos` (ADR-097, could
ship with the 0.3.0 API changes); `SpanOptions.headers` (ADR-101); the saga step context
(ADR-102); the `SystemClient` type (ADR-103).

## How to re-run

```bash
sudo dockerd &                       # in the cloud container
docker compose up -d postgres
docker run -d --name nats -p 4222:4222 nats:2 -js
psql postgres://temenos:temenos@localhost:15429/temenos_test -c 'create database spike_broker'
bun install
cd spikes/ms-loans && bunx tsc --noEmit -p .                # 1 (and ms-gateway: 7)
bun spikes/ms-eden-scale/gen.ts 100 spikes/ms-loans/src/_scale   # 1, scale (GROUP=10 to group)
bun spikes/ms-nats/src/semantics.ts                        # 2
bun spikes/ms-pgbroker/src/bench.ts table pgboss nats       # 3
bun spikes/ms-pgbroker/src/outbox.ts                       # 4 (pauses the `nats` container)
bun spikes/ms-otel/src/trace.ts                            # 5
bun spikes/ms-saga/src/scenarios.ts                        # 6
bun spikes/ms-gateway/src/run.ts                           # 7
```
