# Temenos Microservices — Design (1.x)

> Extension of `design/DESIGN.md` for building systems of several Temenos services, from local
> development to production. Additive only: no breaking change to 1.0 APIs. Items marked
> **[VERIFY]** must be confirmed with a spike before building on them. Examples use the library
> domain (catalog, members, loans, notifications, billing). Never mention or compare with other
> frameworks in code, docs or examples.
>
> **M0 spikes ran early (2026-12-14, research only):** every [VERIFY] below is answered in
> `design/MICROSERVICES-M0.md`, with ADR-097 to ADR-103. The owner accepted them and answered the
> §19 decisions on 2026-12-15. Changes from the spikes are noted inline as *M0:*.

---

## 1. Principles

1. **Modular monolith first.** One Temenos app with clean modules is the default. A module
   becomes a service only when there's a reason (independent scaling, team ownership, different
   release pace). `tmn extract` makes that move mechanical (§14).
2. **A service is a normal Temenos app.** Same 4-file modules, same `routes`, `errors`, `emit`,
   `on`, `job`. Developers learn almost nothing new.
3. **Same code, different transport.** `emit`/`on` work in-process in a monolith and over a
   message broker between services — the call sites don't change.
4. **Typed across service boundaries.** HTTP calls are typed through Eden; events and commands
   are typed through a shared contracts package; breaking changes are caught in CI.
5. **Reliable by default.** Outbox for publishing, inbox for de-duplication, retries with
   backoff, dead-letter queues, timeouts, circuit breakers, trace propagation — all on without
   configuration.
6. **Everything as plugins and CLI.** Brokers, tracing and the gateway are plugins behind
   contracts. Core gains only small, additive APIs (§16).
7. **No platform lock-in.** Runs with Docker Compose, plain VMs or Kubernetes. No service mesh,
   no specific cloud required.

## 2. System layout

A system is a Bun workspace (monorepo) with one folder per service and a shared contracts package:

```
library-system/
├── temenos.workspace.ts        services, shared infra, dev settings
├── package.json                workspaces: ["services/*", "packages/*"]
├── packages/
│   └── contracts/              shared, versioned: events, commands, service API types
│       ├── src/events/         loans.events.ts, members.events.ts …
│       ├── src/commands/       billing.commands.ts …
│       └── src/index.ts
├── services/
│   ├── catalog/                a normal Temenos app (src/modules/books …)
│   ├── members/
│   ├── loans/
│   ├── billing/
│   ├── notifications/
│   └── gateway/                optional edge service (§8)
├── infra/                      generated: compose.yml, k8s/ (§13)
└── AGENTS.md                   system-level rules for AI agents
```

```ts
// temenos.workspace.ts
export default defineWorkspace({
  name: 'library-system',
  services: {
    catalog:       { path: 'services/catalog',       port: 3001 },
    members:       { path: 'services/members',       port: 3002 },
    loans:         { path: 'services/loans',         port: 3003 },
    billing:       { path: 'services/billing',       port: 3004 },
    notifications: { path: 'services/notifications', port: 3005 },
    gateway:       { path: 'services/gateway',       port: 3000 },
  },
  broker: 'nats',                      // which broker plugin the system uses (§5)
  database: 'per-service',             // each service gets its own database (§6)
})
```

## 3. Synchronous calls (HTTP)

Use for queries that need an answer now ("is this book available?"). Not for things that can
happen later — use events or commands for those.

```ts
// services/loans/src/modules/loans/loans.service.ts
import { service } from 'temenos/services'
import type { App as CatalogApp } from '@library/catalog'

const catalog = service<CatalogApp>('catalog')       // typed Eden client, URL from env/workspace

const { data: book, error } = await catalog.books({ id: input.bookId }).get()
if (error?.status === 404) throw LoanError.BOOK_NOT_FOUND()   // error.value.code: 'NOT_FOUND'
if (error) throw error                                          // → 503 (or 502 for a 4xx)
```

*M1 (ADR-105): narrow by `status` first (Elysia types `422` with its own shape); no answer
(timeout, unreachable, circuit open, bulkhead full) is a typed `503`/`504` error; a thrown
`error` answers `503 SERVICE_UNAVAILABLE` or `502 BAD_GATEWAY`. Breaker and bulkhead are per
client: make one client per service and share it.*

`service(name)` gives, by default:
- **Location**: `CATALOG_URL` env (validated at startup); in dev, from `temenos.workspace.ts`;
  in Kubernetes, the service's DNS name. No discovery system needed.
- **Timeouts** (default 3 s), **retries** with backoff + jitter for safe methods (GET/HEAD and
  POST with `Idempotency-Key`), **circuit breaker** per target service.
- **Propagation**: `requestId`, trace context, the acting user and the tenant (as signed claims,
  §7, ADR-121) and the time the request has left (`x-timeout-ms`, ADR-123: no call outlives its
  request, down the whole chain).
- **Service authentication**: a short-lived service token on every call (§7).
- **Typed errors**: the callee's error codes are typed in `error.value.code`.
- **Bulkhead**: max concurrent calls per target (default 100) so one slow service can't exhaust
  the caller.

Internal-only routes: `routes('/internal/…', { internal: true })` accepts only service tokens and
is hidden from public docs and the gateway.

gRPC: not planned. Revisit only with measured need.

## 4. Asynchronous messaging

### 4.1 Events (publish/subscribe — "something happened")

Defined once in the contracts package, versioned:

```ts
// packages/contracts/src/events/loans.events.ts
export const LoanCreated = event('loans.loan-created', t.Object({
  loanId: t.String(), memberId: t.String(), bookId: t.String(), dueAt: t.Date(),
}), { version: 1 })
```

```ts
// services/loans — publishing (unchanged API)
await transaction(async () => {
  const [loan] = await db.insert(loans).values(...).returning()
  emit(LoanCreated, { loanId: loan.id, memberId, bookId, dueAt: loan.dueAt })
})

// services/notifications — subscribing (unchanged API)
on(LoanCreated, async ({ memberId, dueAt }) => {
  await mail.queue({ to: await memberEmail(memberId), template: LoanConfirmation, props: { dueAt } })
})
```

What the framework does underneath:
- **Outbox**: `emit` inside a transaction writes to the service's outbox table; a relay publishes
  to the broker after commit. Nothing is published for rolled-back work.
- **At-least-once delivery** to every subscribing service (one consumer group per service; each
  message handled by one instance of that service).
- **Inbox (de-duplication)**: each consumer records processed message ids, so a redelivered
  message isn't handled twice. Handler + inbox record run in one transaction.
- **Retries** with exponential backoff (default 5 attempts), then the **dead-letter queue** (§9).
- **Ordering**: per `key` (default: the first id field, e.g. `loanId`) when the broker supports it.
  *M0 (ADR-098, ADR-100): ordering costs a serial consumer per partition, so make it opt-in per
  event; it holds for writes the application serializes per key.* *ADR-112: `event(…, { version: 1,
  ordered: true })` (or `ordered: 'memberId'`); a retry holds back only its key (its partition on
  NATS), and a message that could not be published holds back the later ones of its key.*
- **Envelope**: id, type, version, occurredAt, source service, requestId, trace context, actor.
- Events not exported from `packages/contracts` stay in-process (module-internal events).
  *M2 (ADR-108): the runtime knows a contract event by its `version` (`event(…, { version: 1 })`);
  it travels over the broker only in an app with a broker plugin. The outbox is the existing one
  (one `temenos.publish` row per message, relayed right after commit), and the inbox records each
  listener's handling in that listener's own transaction.*

### 4.2 Commands (point-to-point — "please do this")

```ts
// packages/contracts/src/commands/billing.commands.ts
export const ChargeLateFine = command('billing.charge-late-fine', t.Object({
  memberId: t.String(), loanId: t.String(), amount: Money(),
}), { owner: 'billing', version: 1 })

// services/loans
await send(ChargeLateFine, { memberId, loanId, amount: rupees(50) })   // via outbox

// services/billing
handle(ChargeLateFine, async (cmd) => { ... })                          // exactly one handler
```

Same reliability as events (outbox, inbox, retries, DLQ). `tmn doctor` checks each command has
exactly one handler in the system, in its `owner` service.

### 4.3 Choosing

| Need | Use |
|---|---|
| Answer needed now | HTTP (`service()`) |
| Tell others something happened | Event (`emit` / `on`) |
| Ask one service to do something, result not needed now | Command (`send` / `handle`) |
| Multi-service workflow with undo on failure | Saga (§6.3) |
| Background work inside one service | Job (`job` / `queue`) — unchanged |

## 5. Broker plugins

**Broker contract:** `publish(envelope)`, `subscribe(topic, group, handler, { prefetch })`,
`ack/nack`, `deadLetter`, `ping`, capabilities (`ordering`, `delay`, `retention`).
All providers pass the shared broker contract suite (`temenos/testing/contracts`).

| Plugin | When | Notes |
|---|---|---|
| `@temenosjs/broker-postgres` | Small systems, local dev, tests | No new infrastructure: uses Postgres. *M0 (ADR-099): own tables + LISTEN/NOTIFY, not pg-boss; ~1,000 events/s, p99 17 ms* |
| `@temenosjs/nats` | **Default for production** | NATS JetStream: durable streams, consumer groups, ordering by subject, light to run. *M0 (ADR-098): every contract member maps; server 2.12+* |
| `@temenosjs/kafka` | High-volume event streams, long retention | Later |
| `@temenosjs/rabbitmq` | Teams already on RabbitMQ | Later: the existing plugin (today a `Queue` provider) also implements `Broker`; no second RabbitMQ package |

Switching brokers changes one line in `temenos.workspace.ts` and each service's `app.ts` plugin,
never handler code.

## 6. Data

### 6.1 Database per service
- Each service owns its tables and migrations. No service reads another service's database —
  `tmn doctor` fails if a service imports another service's `*.schema.ts` tables.
- Shared code is only `packages/contracts` (types, schemas) and libraries — never tables.

### 6.2 Data other services need
- **Ask** via HTTP when the data must be current.
- **Copy** via events when it's read often: a local read model kept up to date by `on(...)`
  (e.g. `loans` keeps `book_titles` from `catalog.book-updated`). Read models are marked with
  `readModel()` so tools know they're derived and can be rebuilt (`tmn replay`, §9).

### 6.3 Sagas (multi-service workflows)

Default is choreography (services react to each other's events). When a workflow needs
explicit steps and undo, use an orchestrated saga:

```ts
// services/loans/src/modules/loans/borrow.saga.ts (as built, ADR-114: a builder, so results are typed)
export const BorrowSaga = defineSaga('borrow-book', {
  input: t.Object({ memberId: t.String(), bookId: t.String() }),
  timeout: '2m',
})
  .step('check-member', { run: ({ memberId }) => members.standing(memberId) })
  .step('reserve-copy', {
    run: ({ bookId }) => send(ReserveCopy, { bookId }),
    waitFor: CopyReserved, failOn: CopyUnavailable,
    undo: (_i, copy) => copy && send(ReleaseCopy, { copyId: copy.copyId }),
  })
  .step('create-loan', {
    run: (i, ctx) => loanService.create({ ...i, copyId: ctx.results['reserve-copy'].copyId }),
    undo: (_i, loan) => loanService.cancel(loan.loanId),
  })
await BorrowSaga.start({ memberId, bookId })
```

- State persisted in the owning service's `sagas` table; survives restarts.
- On failure or timeout, completed steps' `undo` run in reverse order.
- Each step is idempotent (step id + saga id), retried with backoff. *M0 (ADR-102): a resumed
  step runs again, so `run`/`undo` get a `ctx.key` to use as the idempotency key.*
- `tmn sagas list|show <id>` for running/failed sagas.

### 6.4 Migrations across services
- Each service migrates independently, as a job before its rollout (§13).
- Changes that affect other services follow **expand → migrate → contract**: add new fields /
  event versions first, move consumers, then remove the old ones.

## 7. Identity and security

- **Users** log in at one service (identity, e.g. `members` with Better Auth) or at the gateway.
  Other services verify user JWTs with the identity service's public keys (JWKS, cached).
- **Acting user propagation**: `service()` calls and message envelopes carry the acting user as
  a signed claim; the receiving service gets the same typed `user` in handlers.
- **Service-to-service authentication**: each service has an identity; calls carry a short-lived
  signed token (audience = target service, expiry ≤ 5 min). Keys from env/secret store, rotation
  supported. Internal routes require it. mTLS supported when the platform provides it, not required.
  *M1 (ADR-105): HS256 tokens (60 s) signed with one shared `SERVICE_SECRET`
  (`SERVICE_SECRET_PREVIOUS` during rotation), in `x-service-token`; identity from
  `createApp({ service: { name } })` or `SERVICE_NAME`; per-service asymmetric keys are an
  additive option for M5.*
- **Tenant propagation** (ADR-121): the tenant of the work goes in the service token (`tnt`) and in
  a signed `temenos-tenant` message header; the callee and the consumer work for that tenant.
- **Authorization stays with the data owner**: the service owning the data checks permissions;
  callers can't bypass it.
- **Broker security**: per-service broker credentials, publish/subscribe permissions limited to
  that service's own topics and its subscriptions (generated by `tmn gen infra`).
- **PII in messages**: `pii: true` fields are redacted in message logs and DLQ views; optional
  payload encryption for `encrypt: true` fields.

## 8. Gateway (optional)

`@temenosjs/gateway`: a Temenos service at the edge.

```ts
createApp()
  .use(gateway({
    routes: {
      '/catalog/*': 'catalog',
      '/loans/*':   'loans',
      '/members/*': 'members',
    },
    auth: 'verify',          // verify user tokens once at the edge, forward the claim
    rateLimit: { max: 120, per: '1m', by: 'user' },
  }))
```

- One public entry point, CORS and rate limits in one place, internal routes never exposed.
- **Combined API docs**: merges every service's OpenAPI into one `/docs`.
- **Combined typed client**: the frontend gets one Eden-style client over all services, typed by
  `SystemClient<{ catalog: CatalogApp, loans: LoansApp, … }>` from `temenos/services`
  *M0 (ADR-103): verified with a type-level composition of the `App` types; ops and `internal`
  routes must be dropped from it.*
- Systems may skip the gateway and expose services directly, or use any reverse proxy.

## 9. Operations and resilience

- **Tracing**: the existing `@temenosjs/opentelemetry` plugin, extended to trace broker messages
  through the existing `Tracing` contract (optional members only; API-REVIEW §9) (it already traces requests, `http` calls,
  transactions and jobs) — trace context in message headers. Logs include `traceId`.
  *M0 (ADR-101): `emit` saves the context with the outbox row; consumers continue it through an
  optional `SpanOptions.headers` (not `startRequest`, whose `enterWith` leaks between messages).*
- **Health**: `/ready` includes the broker connection and outbox backlog;
  `/metrics` adds outbox lag, consumer lag, DLQ size, retry counts, circuit breaker state.
- **Dead-letter queue**: `tmn dlq list|show|retry|discard`; alerts via metrics.
- **Replay**: `tmn replay <event> --since <time> --to <service>` rebuilds read models
  (needs broker retention; Postgres broker keeps 7 days by default).
- **Backpressure** (ADR-123): at most `createApp({ service: { concurrency } })` messages (default 5)
  per instance across all subscriptions, prefetch never above it; while the service's database
  does not answer, the instance closes its subscriptions instead of dead-lettering messages, and
  subscribes again once it answers.
- **Graceful shutdown**: stop taking HTTP and new messages, finish in-flight work, flush the
  outbox relay, then close plugins.
- **Failure defaults**: broker down → outbox keeps writing (nothing lost), relay retries;
  dependency service down → circuit opens, callers get `503 SERVICE_UNAVAILABLE` quickly.

## 10. Local development

```bash
tmn dev --all              # starts infra (compose) + every service with hot reload
tmn dev loans catalog      # only some services; others proxied or stubbed
```

- One terminal with logs from all services, colored and prefixed by service, filterable by
  `requestId`/`traceId`.
- Infra for development: `tmn new system` writes `compose.yml` (Postgres, NATS when chosen) and a
  `.env` with the secret and broker address; `tmn dev --all` creates each service's local databases
  and applies migrations first (ADR-122). `infra/compose.yml` from `tmn gen infra` is for deploys.
- `broker: 'postgres'` works locally with no extra container.
- Inspecting messages, DLQ and sagas locally is done with `tmn dlq`, `tmn sagas` and the local
  tracing UI. A devtools UI is not part of 1.x (see §17); `@temenosjs/devtools` could host one later (`design/DEVTOOLS.md` §6).

## 11. Testing

| Level | Tool |
|---|---|
| One service | `testApp(app, { broker: 'memory' })` — `t.broker.published(LoanCreated)`, `t.broker.deliver(event)`, `t.commands.sent(ChargeLateFine)` |
| Calls to other services | `service()` clients replaced with typed fakes: `t.services.catalog.books.get.returns({...})` |
| Contracts | `tmn contracts check`: compares `packages/contracts` with the last released version and fails on breaking changes (removed/renamed fields, type changes, required field added) |
| Several services together | `testSystem(['catalog','loans','notifications'], { broker: 'memory' })` boots services in one process with an in-memory broker and per-service test databases |
| Sagas | `t.sagas.run(BorrowSaga, input)` with step-level fault injection |
| Failures | Fault helpers: broker down, service slow/down, duplicate delivery, out-of-order delivery |

Every feature in this document is proven with test fixtures inside the test suite (no example
apps).

## 12. Contracts and versioning

- `packages/contracts` is versioned (Changesets) and released with the system.
- **Compatible changes** (minor): add optional fields, add events/commands.
- **Breaking changes**: publish a new version (`{ version: 2 }`) alongside the old; consumers
  move; the old version is removed after a deprecation window. Publishers can emit both versions
  during migration (`emit` with `alsoAs: 1` mapping). *ADR-113: declared on the new version,
  `event(…, { version: 2, alsoAs: { event: V1, map } })`, so every publisher sends both.*
- `tmn contracts check` runs in CI; `tmn contracts graph` shows who publishes/consumes what.
- HTTP API changes between services are caught at compile time through Eden types, plus
  `tmn doctor` warnings for routes called by other services (`internal` routes inventory).

## 13. Deployment

```bash
tmn build --all --binary        # one binary per service
tmn gen infra --target compose  # production compose file
tmn gen infra --target k8s      # Deployment, Service, HPA, probes, ConfigMap/Secret refs, migration Job
tmn gen infra --target helm     # the same as a Helm chart (ADR-133)
```

- Probes from `/health` (liveness) and `/ready` (readiness); resources and replicas are changed
  per service in the kustomize overlay `infra/k8s/production/`, which is the user's (ADR-129).
- Env per service generated from each service's env schema; secrets referenced, never written.
- Migrations run as a pre-deploy job per service.
- Rolling deploys are safe because of: graceful shutdown, outbox/inbox, versioned contracts,
  expand → contract migrations.
- `tmn deploy` is out of scope: output works with any CI/CD.

## 14. Extracting a module into a service

```bash
tmn extract loans --to services/loans
```

1. **Check**: `tmn doctor` boundary rules pass for the module (no other module reads its tables
   or imports its internals). Otherwise, list what must change first and stop.
2. **Create** a new service app with the module's 4 files, tables and migrations.
3. **Replace calls**: other modules' direct calls to `loanService` become `service('loans')`
   HTTP calls (internal routes generated) or commands; in-process events used across the boundary
   move to `packages/contracts` and travel over the broker.
4. **Leave a bridge** in the monolith (optional) so old callers keep working during migration.
5. **Data**: generate a data migration plan (copy tables to the new database, cut-over steps).
   Data moves are reviewed and run by a person — never automatically.
6. **Report** what changed and what needs manual review.

## 15. CLI additions

`tmn new system <name>` · `tmn gen service <name>` · `tmn dev --all|<services>` · `tmn build --all`
· `tmn extract <module> --to <path>` · `tmn contracts check|graph` · `tmn dlq list|show|retry|discard`
· `tmn replay` · `tmn sagas list|show` · `tmn gen infra --target compose|k8s|helm` · `tmn doctor --system`.
All support `--json`. The AI kit gains a `temenos-microservices` skill (when to split, how to
add events/commands/sagas, how to extract).

## 16. API additions (all additive, ADR required)

| Where | Additions |
|---|---|
| `temenos` | `event(..., { version })` option; `command`, `send`, `handle`; `defineSaga` (steps get `ctx.key`, ADR-102); `readModel`; `ErrorBody` type (ADR-097, shipped early) |
| `temenos/services` | `service<App>(name)`; `SystemClient<{ …services }>` type (ADR-103, with the gateway) |
| `temenos/workspace` | `defineWorkspace` |
| `temenos/testing` | `testSystem`, broker/service/saga fakes, fault helpers, broker contract suite |
| Contracts | `Broker`; `SpanOptions.headers` on `Tracing` (ADR-101, shipped early; not a second tracing contract, API-REVIEW §9) |
| Plugins | new: `@temenosjs/broker-postgres`, `@temenosjs/nats`, `@temenosjs/gateway`; later `@temenosjs/kafka`. Extended: `@temenosjs/opentelemetry` (broker spans); later `@temenosjs/rabbitmq` (`Broker`) |

`emit`, `on`, `job`, `queue`, `routes`, `errors` keep their 1.0 signatures.

## 17. Out of scope

Service mesh implementation, service discovery systems (env/DNS is enough), event sourcing
framework, distributed transactions (2PC), gRPC, a deploy tool, GraphQL federation, a devtools
UI (a later `@temenosjs/devtools` panel, `design/DEVTOOLS.md` §6, with its own ADR).

## 18. Phases

Same workflow as the core build: tests first, fixtures only, quality gates, changesets, ADRs.

**M0 — Spikes**
Run early as research on 2026-12-14; results in `design/MICROSERVICES-M0.md`.
- [x] Eden types across workspace packages (service A imports B's `App` type): type-check time and correctness (ADR-097)
- [x] NATS JetStream semantics vs the Broker contract (consumer groups, ack, redelivery, ordering, DLQ) (ADR-098)
- [x] Postgres broker throughput and latency (cloud container, not the benchmark box) (ADR-099)
- [x] Outbox relay design: polling vs LISTEN/NOTIFY; publish latency; behavior when the broker is down (ADR-100)
- [x] Trace context through HTTP and message headers with OpenTelemetry on Bun (ADR-101)
- [x] Saga state persistence and resume after crash (ADR-102)
- [x] Gateway: combining several services' Eden types into one client (ADR-103)
- [x] ADR per spike; owner approved the API changes (ADR-097, 101, 102, 103) on 2026-12-15
**Exit:** every [VERIFY] resolved. Done.

**M1 — Workspace and typed HTTP**
- [ ] `defineWorkspace`, `tmn new system`, `tmn gen service`
- [ ] `service<App>()` with location from env/workspace, timeouts, retries, circuit breaker, bulkhead
- [ ] Service identity + service tokens; `internal: true` routes
- [ ] Propagation: requestId, acting user, trace context
- [ ] `tmn dev --all` with combined logs
- [ ] `tmn doctor --system`: cross-service table imports, internal routes inventory
**Exit (fixtures):** two-service fixture system; typed call, typed error, timeout, open circuit,
rejected call without a service token, acting user visible in the callee.

**M2 — Broker, outbox, inbox**
- [x] Broker contract + contract suite; in-memory broker for tests (ADR-108)
- [x] `@temenosjs/broker-postgres`, then `@temenosjs/nats` (ADR-109, ADR-110)
- [x] Outbox table + relay; inbox de-duplication; retries; DLQ; envelope; ordering keys *(ADR-108: the ADR-046 outbox relays to the broker, `inboxTable()`; ordering keys `event(…, { ordered })`, ADR-112)*
- [x] `emit`/`on` routed to the broker for events exported from contracts (marked by `event(…, { version })`, ADR-108)
- [x] `tmn dlq …`; metrics: outbox lag, consumer lag, DLQ size *(ADR-111: DLQ size, published/handled counters; ADR-112: outbox and consumer lag)*
**Exit:** no publish on rollback; duplicate delivery handled once; broker outage loses nothing;
poison message lands in DLQ and can be retried; both brokers pass the contract suite.

**M3 — Contracts and commands**
- [x] `packages/contracts` template; event `version`; `command`/`send`/`handle` (ADR-113)
- [x] `tmn contracts check|graph`; dual-version publishing *(ADR-113: against `contracts.json`, plus `update`; `alsoAs` on the definition)*
- [x] doctor: one handler per command, in its owner service
**Exit:** CI fails on a breaking contract change; v1 → v2 migration fixture passes.

**M4 — Sagas and read models**
- [x] `defineSaga` with steps, waitFor, undo, timeout, persistence, resume (ADR-114)
- [x] `readModel` + `tmn replay` (ADR-115)
- [x] `tmn sagas …` (list, show, retry)
**Exit:** saga fixture compensates on failure and timeout, resumes after crash; read model rebuilt by replay.

**M5 — Security and observability**
- [x] JWKS user verification across services; acting-user claims in messages (ADR-116)
- [x] Broker credentials/permissions generation (`tmn contracts permissions`, NATS)
- [x] `@temenosjs/opentelemetry` traces through `Tracing`: traces across HTTP, broker, jobs, DB; `traceId` in logs
- [x] Message log redaction; optional payload encryption
**Exit:** one trace covers caller → loans → broker → notifications; a service can't publish to
another service's topic; PII absent from message logs.

**M6 — Gateway and testing**
- [x] `@temenosjs/gateway`: routing, auth at edge, rate limits, merged OpenAPI, combined client (ADR-117; shipped after the first microservices release, 1.1.0, as §19 asked)
- [x] `testSystem`, service fakes, saga runner, fault helpers (ADR-117)
**Exit:** fixture system tested end to end in one process; fault tests pass.

**M7 — Deployment, extraction, docs, release**
- [x] `tmn build --all`, `tmn gen infra --target compose` (probes, migration jobs, secret refs) (ADR-118); `--target k8s` (ADR-129); `--target helm`, NetworkPolicies, ServiceMonitor and PrometheusRule (ADR-133)
- [x] `tmn extract` with boundary checks, bridge and data migration plan (ADR-118; the plan is `EXTRACTED.md`, data moves by hand)
- [x] Docs: "Splitting into services" guide, messaging, sagas, contracts, deployment; AI kit skill (`temenos-microservices`)
- [ ] Release as 1.x minor with the owner's approval
**Exit:** fixture monolith → `tmn extract` → two services → generated compose stack runs and
passes the system tests; docs and AI kit updated.

## 19. Owner decisions (answered 2026-12-15)

1. First production broker: **NATS JetStream** (server 2.12+, ADR-098). Kafka and RabbitMQ later.
2. `@temenosjs/gateway` ships **later**, not in the first microservices release. M6 builds the
   testing half first; the gateway and `SystemClient` follow.
3. **Compose only** in M7. The Kubernetes generator comes in a later 1.x release. (Done: ADR-129.)
4. Default numbers **kept**: HTTP call timeout 3 s, bulkhead 100 concurrent calls per target,
   5 message retries with exponential backoff before the DLQ, Postgres broker retention 7 days.
