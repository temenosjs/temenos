---
name: temenos-microservices
description: Work on a system of several Temenos JS services - decide whether to split, add a service, call another service, add events, commands and sagas across services, extract a module into its own service, test the system and deploy it with Compose. Use in a repository with temenos.workspace.ts, or when the user asks to split an app into services.
---

# A system of Temenos JS services

## 1. Should it be a separate service at all?

Default to one app with clean modules. Split a module out only for a reason the user can name:
another team owns it, it must scale or deploy on its own, it needs a different runtime limit, or a
failure in it must not take the rest down. "It is a different domain" alone is a module, not a
service. Say so before splitting.

## 2. Orient (always)

- Read the root `AGENTS.md` and `temenos.workspace.ts` (the services, their ports, the broker).
- `tmn doctor --system --json`: boundaries, service calls, internal routes, contracts, commands.
- `tmn contracts graph`: who publishes and consumes each event and command.
- Inside one service, its own rules apply as in any Temenos JS app (the `temenos-feature` skill).

## 3. Common tasks

| The user wants… | Do |
|---|---|
| A new system | `bunx temenos new system <folder>` (`--broker nats` for NATS; `--db-port` when 5432 is taken, else it picks the next free port), then `docker compose up -d` for its development Postgres and `bun install` |
| A new service | `bunx temenos gen service <name>` (same flags as `tmn new`; it adds the broker, the outbox/inbox/saga tables and the contracts package, with the system's Postgres port), then `bun install`; `bunx temenos dev --all` writes and applies its first migration |
| Data another service owns | `service<App>('<name>')` from `temenos/services`, with `import type { App }` from that service's package; an `internal: true` route on the other side if only services may call it |
| To tell other services something happened | an `event(...)` with `{ version: 1 }` in `packages/contracts`, `emit` it inside the `transaction()` that writes the data, `on(...)` in each reacting service |
| To ask one service to do something, without waiting | a `command(...)` with `{ owner, version: 1 }` in `packages/contracts`, `send(...)` from anywhere, one `handle(...)` in the owner |
| Work across services that must be undone if a later part fails | a saga: `defineSaga(...).step(...)`, `.use(Saga)`, `Saga.start(input)`; `.onDone((input, results) => ...)` / `.onUndone((input, reason) => ...)` to mark the result (never a no-op step's undo); `failOn: { event, reason: (data) => ... }` words a refusal. Runs track steps by name: adding or removing a step is safe while runs are in flight, renaming one is not |
| A local copy of another service's data | `readModel('<name>', { reset }).from(Event, upsert)`; `tmn replay <name> --yes` rebuilds it |
| To move a module of an app into its own service | `tmn extract <module> --check`, fix what it lists, then `tmn extract <module>`; follow `EXTRACTED.md` |
| One public entry point | a `gateway` service with `gateway({ routes })` from `@temenosjs/gateway` |
| To deploy | `tmn build --all`, `tmn gen infra --target compose`, `--target k8s` or `--target helm` |

## 4. Rules that keep a system healthy

- Each service owns its tables. Never import another service's code or tables; only its `App` type.
- A contract version never breaks: removing or renaming a field, changing a type or adding a
  required field is a new version (`{ version: 2, alsoAs: { event: V1, map } }`). After any
  change: `tmn contracts check`, then `tmn contracts update` and commit `contracts.json`.
- Listeners and command handlers may run twice: write them as upserts, or check before writing.
  Add `inbox: inboxTable()` and `outbox: outboxTable()` to `drizzle(db, { ... })` in every service.
- Only add `ordered: true` to an event when a consumer needs one thing's messages in order.
- Every service needs `createApp({ service: { name } })` and the same `SERVICE_SECRET`.
- The tenant (`createApp({ tenant })`) travels with calls and messages on its own: never put it in
  a contract's payload to pass it along, and do not resolve it again in a service behind the gateway.
- A flood of messages is limited per instance by `service: { concurrency }` (default 5): raise it
  with the database pool, never above it. A call inside a request gets only the request's time left.
- A message to the broker may be at most 1 MB (`service: { maxMessageSize }`); a larger `emit`
  throws. Send ids, not documents; put large data in storage and send its key.
- Personal data in a contract: `t.String({ encrypt: true })` or `{ pii: true }`.
- Data moves between databases are planned and run by a person, never by you: `tmn extract`
  writes the plan in `EXTRACTED.md`; show it to the user.

## 5. Test

- One service, with the others faked:
  `const catalog = fakeService<CatalogApp>('catalog')`, `catalog.books({ id: 'b1' }).get.returns({...})`,
  `catalog.restore()` at the end (from `temenos/testing`).
- The whole system in one process: `const system = testSystem({ catalog: catalogApp, loans: loansApp })`,
  `await system.ready()`, `await system.settle()` after work that sends messages, `await system.stop()`.
  `system.loans.client` calls with nobody logged in, `system.loans.as(user)` as a user. A database
  per service: import each app inside `withEnv({ DATABASE_URL }, () => import('@sys/loans'))`.
- Failures: `system.faults.down('catalog')`, `slow('catalog', '5s')`, `failing('catalog', 500)`,
  `brokerDown()`, `duplicate()` (or `duplicate((m) => m.topic === ...)` for some), `outOfOrder(async () => { ... })`, then `heal()`.
- Sagas: `await runSaga(t, BorrowSaga, input, { faults: { 'open-loan': 'fail' } })` and check
  `status`, `results` and `log`.

## 6. Run and deploy

- Locally: `tmn dev --all` (creates missing local databases and applies migrations, then runs every
  service with one log; `--grep <requestId>` follows one request, its saga steps, commands and
  events included, through every service). Run `tmn` commands such as
  `tmn sagas list` inside a service folder: they get the system's `.env` there.
- Inspect: `tmn dlq list`, `tmn sagas list`, the shipped Grafana dashboard and alerts (`node_modules/temenos/ops/`), `/metrics` of each service (`temenos_messaging_paused`
  is 1 while a service waits for its database).
- Build: `tmn build --all` (or `--binary`).
- Compose: `tmn gen infra --target compose` writes `infra/compose.yml` (each service, its
  migration job, Postgres with a role and a database per service, the broker and Redis behind a
  password), `infra/service.Dockerfile` and `infra/.env.example` (`SERVICE_SECRET`, one
  `<SERVICE>_DB_PASSWORD` per service, `REDIS_PASSWORD`, `NATS_PASSWORD`: all required). Then `cp infra/.env.example infra/.env`, fill it in, and
  `docker compose -f infra/compose.yml --env-file infra/.env up --build`.
- Kubernetes: `tmn gen infra --target k8s` writes `infra/k8s/base/` (regenerated: per service a
  Deployment with `/health`/`/ready` probes, Service, autoscaler, disruption budget, migration Job;
  an Ingress to the gateway), `infra/k8s/production/kustomization.yaml` (the user's overlay: make
  every change there), `infra/k8s/secrets/*.env.example` and `build.sh`/`deploy.sh`. Each service
  has its own Secret (its database) and reads `<system>-shared` (`SERVICE_SECRET`, broker). Deploy
  with `infra/k8s/build.sh <registry> <tag> --push` then `infra/k8s/deploy.sh <registry> <tag>`.
  NetworkPolicies are components that new overlays turn on: `network-policies` (only the gateway
  is reachable from outside the system; Prometheus from the `monitoring` namespace) and
  `network-isolation` (default deny; a service reaches DNS, the other services, its stores by
  port and public addresses; a store on an unusual port is a patch of `<service>-egress`). With the Prometheus operator,
  add `../components/prometheus-operator` (ServiceMonitor + the shipped alerts; `METRICS_TOKEN` in
  `<system>-shared`).
- Helm: `tmn gen infra --target helm` writes the same as a chart, `infra/helm/<system>/`
  (regenerated) and `infra/helm/values.production.yaml` (the user's: host, TLS, replicas,
  `serviceMonitor`/`prometheusRule`); `infra/helm/deploy.sh <registry> <tag>` runs `helm upgrade
  --install`, migrations first as a hook.
- Broker permissions: `tmn contracts permissions --out infra/nats/auth.conf`.

## 7. Before you say it is done

`tmn doctor --system`, `tmn contracts check`, each service's `bun test` and type check, and a
`testSystem` test for any flow that crosses services.
