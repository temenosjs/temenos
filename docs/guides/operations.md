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

A successful call to these routes (and to `/metrics`) is logged at `debug`, not `info`, so probes
every few seconds do not fill the log; a failed one is logged as usual.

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
- With an Ai plugin: `temenos_ai_requests_total{provider,model,outcome}`,
  `temenos_ai_tokens_total{provider,model,type}` and `temenos_ai_request_duration_seconds`
  (see [AI models](./ai.md)).
- Your own metrics (below).

`route` is the route pattern (`/loans/:id`), never the raw path, so the number of series stays small;
a path no route matches is `unmatched`. The three routes above are not counted. Every instance has
its own numbers: Prometheus scrapes each one.

Not in `/metrics` yet: database pool and queue depth.

## Your own metrics

Count what matters to your app next to the request figures: loans opened, fines paid, books on
loan. Define each metric once, at the top level of a module file, then update it where things happen:

```ts
// src/modules/loans/loans.metrics.ts
import { metrics } from 'temenos'

export const loansOpened = metrics.counter('library_loans_opened_total', {
  help: 'Loans opened, by plan',
  labels: ['plan'],
})
export const booksOnLoan = metrics.gauge('library_books_on_loan', { help: 'Books out right now' })
export const fineSeconds = metrics.histogram('library_fine_calculation_seconds', {
  help: 'Time to work out a fine',
})
```

```ts
loansOpened.inc({ plan: member.plan })      // counter: inc(labels, by = 1)
booksOnLoan.inc()                           // gauge: set(value), inc(), dec()
const fine = await fineSeconds.time(() => calculateFine(loan)) // histogram: observe(value), time(fn)
```

| Kind | Methods | For |
|---|---|---|
| `metrics.counter` | `inc(labels?, by?)` | Things that happen. The name ends in `_total` |
| `metrics.gauge` | `set(value, labels?)`, `inc`, `dec` | Amounts that go up and down |
| `metrics.histogram` | `observe(value, labels?)`, `time(labels?, fn)` | Durations and sizes, for percentiles. `buckets` default to seconds from 5 ms to 10 s |

- **Label values must be few**: a plan, a status, a kind. Never an id or an email: each distinct set
  of values is its own series, and a metric keeps at most 1,000 (new ones are dropped, with a warning).
- Names are letters, digits and `_`. Start them with your app's name; `http_`, `process_` and
  `temenos_` are the framework's.
- Defining the same metric twice the same way returns the same one; the same name with other labels
  is refused.
- Like the request figures, values live in this process: each instance serves its own and Prometheus
  adds them up. In tests, `resetMetrics()` from `temenos/testing` sets every value back to zero.
