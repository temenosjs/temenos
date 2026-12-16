# Health, readiness and metrics

`createApp()` adds three routes for the things that watch your app: a load balancer, an orchestrator
and a monitor. They need no login, are not rate limited, and are not in the API reference.

| Route | Answers | Default |
|---|---|---|
| `/health` | `200 { status: 'ok' }` while the process runs | on |
| `/ready` | `200` when every plugin's health check passes, `503` when one fails or the app is shutting down | on |
| `/metrics` | Prometheus text | **off** |

```ts include=snippets/operations/operations.ts#config
```

Each is `false` (turn it off), or `{ path, token }`. A token means callers must send
`Authorization: Bearer <token>`; `/metrics` takes it from `METRICS_TOKEN` when you do not pass one.
The token must be at least 8 characters. In production, `/metrics` with no token logs a warning.

## `/health` and `/ready`

Point the orchestrator's **liveness** probe at `/health` (restart the process if it fails) and the
**readiness** probe at `/ready` (stop sending traffic while it fails). `/ready` runs the health check of
every plugin that has one (the database, Redis, pg-boss, BullMQ) and lists them:

```json
{ "status": "unavailable", "checks": [{ "plugin": "drizzle", "ok": false, "error": "connection refused" }] }
```

The `error` text is left out in production, because it can name hosts. Once shutdown begins `/ready`
answers `503 { status: 'stopping' }`, so traffic drains before the app stops.

Your own plugin adds a check with `health`:

```ts include=snippets/operations/operations.ts#plugin
```

## `/metrics`

Prometheus text format, from this process's memory:

- `http_requests_total{method,route,status}`: requests handled.
- `http_request_errors_total{method,route}`: requests that ended in a 5xx.
- `http_request_duration_seconds` histogram `{method,route}`: use `histogram_quantile(0.99, ...)` for p99.
- `http_requests_in_flight`.
- `process_uptime_seconds`, `process_resident_memory_bytes`, `process_heap_used_bytes`, `process_cpu_seconds_total`.
- With an outbox table: `temenos_outbox_pending` and `temenos_outbox_lag_seconds` (events written
  and not delivered yet, and the age of the oldest).
- With a broker plugin: the message counters, consumer backlog and dead letters listed in
  [Microservices](./microservices.md#dead-letters).

`route` is the route pattern (`/loans/:id`), never the raw path, so the number of series stays small;
a path no route matches is `unmatched`. The three routes above are not counted. Every instance has
its own numbers: Prometheus scrapes each one.

Not in `/metrics` yet: database pool and queue depth.
