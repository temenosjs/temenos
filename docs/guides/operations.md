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

## Dashboards and alerts

The `temenos` package ships a Grafana dashboard and Prometheus alert rules for these metrics, made for
the version you run:

```bash
ls node_modules/temenos/ops
# grafana/temenos.json             the dashboard: requests, events and messages, process, AI
# prometheus/temenos-alerts.yml    alert rules, grouped by scrape job (one alert per service)
# prometheus/temenos-alerts.test.yml   their unit tests: promtool test rules temenos-alerts.test.yml
```

- **Dashboard.** In Grafana, Dashboards → New → Import, and upload `temenos.json`, or provision it from
  a folder. Pick your Prometheus data source; the Service and Instance lists come from the scrape
  jobs. Panels: requests per second, 5xx share, p50/p95/p99, slowest, busiest and failing routes,
  in-flight requests per instance, published and handled messages, consumer and outbox lag, dead
  letters, paused instances, memory, CPU, restarts and AI calls and tokens.
- **Alerts.** Add the file to `rule_files:` in `prometheus.yml` (with the Prometheus Operator, put its
  `groups` in a `PrometheusRule`). The rules:

| Alert | Fires when | Severity |
|---|---|---|
| `TemenosHighErrorRate` | over 5% of a service's requests answer 5xx for 5 minutes | page |
| `TemenosSlowRequests` | p95 over 1 s for 10 minutes | ticket |
| `TemenosRequestsPilingUp` | over 200 requests in flight on one instance for 5 minutes | ticket |
| `TemenosInstanceDown` | Prometheus cannot scrape an instance for 2 minutes | page |
| `TemenosOutboxBacklog` | the oldest undelivered event is over 5 minutes old | page |
| `TemenosConsumerLag` | messages on a topic wait over 5 minutes, for 10 minutes | ticket |
| `TemenosDeadLetters` | a service has messages in its dead-letter queue | ticket |
| `TemenosMessagesRetrying` | over 20% of a topic's deliveries are retried, for 10 minutes | ticket |
| `TemenosMessagingPaused` | an instance stopped taking messages because its database does not answer | page |
| `TemenosMemoryHigh` | resident memory over 1.5 GB for 15 minutes (set it near your limit) | ticket |
| `TemenosRestarting` | an instance restarted 3 or more times in 30 minutes | ticket |

The numbers are starting points: tune them to your traffic before they page anyone. Each alert's
description says where to look first. Scrape every instance with a token when `/metrics` has one:

```yaml
scrape_configs:
  - job_name: loans                # the Service list and the alerts group by this name
    authorization: { credentials_file: /run/secrets/metrics_token }
    static_configs: [{ targets: ['loans-1:3000', 'loans-2:3000'] }]
```

To see them working before production, follow [Load and chaos testing](./load-testing.md).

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
