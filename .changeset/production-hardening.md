---
"temenos": minor
"@temenosjs/drizzle": minor
"@temenosjs/kysely": minor
"@temenosjs/prisma": minor
"@temenosjs/mongodb": minor
---

Production hardening (ADR-129):

- Listeners (`on`) and jobs (`queue.add`) run in the tenant they were emitted or added in. The outbox stores it in a new `tenant_id` column: `outboxTable()` has it, so run `tmn db generate` and `tmn db migrate` after upgrading (Kysely and Prisma: `alter table outbox_events add column tenant_id text`). Until then events are delivered as before, with no tenant, and one warning.
- `createApp({ service: { maxMessageSize } })`, default 1 MB: a larger broker message throws at `emit`/`send` instead of being refused by the broker on every retry.
- Any variable can come from a file: `NAME_FILE=/run/secrets/name` (Docker and Kubernetes secrets), for `defineEnv` variables and the framework's own (`SERVICE_SECRET`, `DATABASE_URL`, …).
- `/ready` counts a health check that takes over 2 s as failing, and `/metrics` leaves out figures that take over 2 s, so neither hangs while the database does.
- Logs and `http_requests_total` count the status of a returned `Response` or `status()`, not 200.
- The package ships a Grafana dashboard, Prometheus alert rules and a k6 load test in `temenos/ops/`.
