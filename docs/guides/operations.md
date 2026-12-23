# Health, readiness and metrics

`createApp()` has routes for the things that watch your app: a load balancer, an orchestrator, a
monitor, and you when memory grows. They need no login, are not rate limited, and are not in the API reference.

| Route | Answers | Default |
|---|---|---|
| `/health` | `200 { status: 'ok' }` while the process runs | on |
| `/ready` | `200` when every plugin's health check passes, `503` when one fails or the app is shutting down | on |
| `/metrics` | Prometheus text | **off** |
| `/heap` | What fills the memory, to [find a leak](#find-a-memory-leak) | **off** |

```ts include=snippets/operations/operations.ts#config
```

Each is `false` (turn it off), or `{ path, token }`. A token means callers must send
`Authorization: Bearer <token>`; `/metrics` takes it from `METRICS_TOKEN` when you do not pass one.
The token must be at least 8 characters, also when it comes from `METRICS_TOKEN`: the app does not
start with a shorter one. Use a long random value (`openssl rand -hex 32`). In production, `/metrics`
with no token logs a warning.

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
- With a database plugin: `temenos_db_transactions_open`, `temenos_db_transaction_wait_seconds`
  (histogram: how long each transaction waited for its connection and `BEGIN`; it grows when the pool
  is too small, whatever the driver) and `temenos_db_timeouts_total{kind}` (`statement` or
  `connection`; see [Pool size and timeouts](./database.md#pool-size-and-timeouts)). Where the driver
  counts its connections (node-postgres, Neon, mysql2, and Kysely given `{ pool }`), also
  `temenos_db_pool_connections{state="busy"|"idle"}`, `temenos_db_pool_waiting` and
  `temenos_db_pool_max`; Bun's SQL and postgres.js tell only `temenos_db_pool_max`.
- For the queries: `temenos_db_query_duration_seconds` (histogram), `temenos_db_slow_queries_total` and
  `temenos_db_repeated_queries_total` (requests with an N+1). The [log](./logging.md#slow-queries-and-n-1)
  says which query.
- `temenos_event_loop_delay_seconds` (histogram: how long nothing else could run) and
  `temenos_event_loop_blocked_total`, while the app listens. The [log](./logging.md#a-blocked-event-loop)
  says which request or job.
- With an outbox table: `temenos_outbox_pending` and `temenos_outbox_lag_seconds` (events written
  and not delivered yet, and the age of the oldest).
- With jobs: `temenos_jobs_handled_total{queue,outcome}` and `temenos_job_duration_seconds{queue}` for
  the runs on this instance, and from the queue itself `temenos_jobs_waiting`, `temenos_jobs_delayed`,
  `temenos_jobs_active` and `temenos_jobs_failed` per `queue` (the job's name) where the queue plugin
  tells them (see [Background jobs](./jobs.md#watch-the-queues)).
- With a broker plugin: the message counters, consumer backlog and dead letters listed in
  [Microservices](./microservices.md#dead-letters).
- With an Ai plugin: `temenos_ai_requests_total{provider,model,outcome}`,
  `temenos_ai_tokens_total{provider,model,type}` and `temenos_ai_request_duration_seconds`
  (see [AI models](./ai.md)).
- Your own metrics (below).

`route` is the route pattern (`/loans/:id`), never the raw path, so the number of series stays small;
a path no route matches is `unmatched`. The routes above are not counted. Every instance has
its own numbers: Prometheus scrapes each one.

## Dashboards and alerts

The `temenos` package ships a Grafana dashboard and Prometheus alert rules for these metrics, made for
the version you run:

```bash
ls node_modules/temenos/ops
# grafana/temenos.json             the dashboard: requests, database, jobs, events and messages, process, AI
# prometheus/temenos-alerts.yml    alert rules, grouped by scrape job (one alert per service)
# prometheus/temenos-rules.yaml    the same rules as a PrometheusRule, for the Prometheus Operator
# prometheus/temenos-alerts.test.yml   their unit tests: promtool test rules temenos-alerts.test.yml
```

- **Dashboard.** In Grafana, Dashboards → New → Import, and upload `temenos.json`, or provision it from
  a folder. Pick your Prometheus data source; the Service and Instance lists come from the scrape
  jobs. Panels: requests per second, 5xx share, p50/p95/p99, slowest, busiest and failing routes,
  in-flight requests per instance, the database pool, connection waits and timeouts, job queues,
  job runs and run time, published and handled messages, consumer and outbox lag, dead
  letters, paused instances, memory, CPU, restarts and AI calls and tokens.
- **Alerts.** Add `temenos-alerts.yml` to `rule_files:` in `prometheus.yml`. On Kubernetes with the
  Prometheus Operator (kube-prometheus-stack), apply `temenos-rules.yaml` instead: the same rules as a
  `PrometheusRule`, `kubectl apply -n <namespace> -f node_modules/temenos/ops/prometheus/temenos-rules.yaml`.
  Your Prometheus loads it when its `ruleSelector` matches the rule's labels; kube-prometheus-stack's
  default wants `release: <its release name>`, so add that label if yours does. The rules:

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
| `TemenosDatabasePoolExhausted` | queries wait for a free connection of the pool for 5 minutes | ticket |
| `TemenosDatabaseConnectionWait` | p95 wait for a transaction's connection over 100 ms, for 10 minutes | ticket |
| `TemenosDatabaseTimeouts` | over 10 statement or connection timeouts in 10 minutes | ticket |
| `TemenosSlowQueries` | over 10 slow queries a minute, for 10 minutes | ticket |
| `TemenosJobsPilingUp` | over 1000 jobs of one queue wait for a worker, for 15 minutes | ticket |
| `TemenosJobsLate` | the oldest due job of a queue waits over 10 minutes | ticket |
| `TemenosJobsFailing` | over 20% of a queue's job runs fail, for 10 minutes | ticket |
| `TemenosMemoryHigh` | resident memory over 1.5 GB for 15 minutes (set it near your limit) | ticket |
| `TemenosEventLoopBlocked` | an instance's event loop was blocked over 10 times in 10 minutes | ticket |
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

## Find a memory leak

Memory that grows for hours and never comes back is a leak: a `Map` nobody empties, a listener added
on every request, a list kept at the top of a module. Turn on the heap routes:

```ts include=snippets/operations/operations.ts#heap
```

They are off by default and always need a token of at least 32 characters (`openssl rand -hex 32`), given here or in `HEAP_TOKEN`: these routes are outside the rate limit, so the token is all that guards them.

1. **Which type grows?** `GET /heap` counts the live objects by type, after a garbage collection. It
   takes a fraction of a second, so ask now and again an hour later:

   ```bash
   curl -H "Authorization: Bearer $HEAP_TOKEN" https://api.example.com/heap > before.json
   ```

   ```json
   { "at": "2026-12-23T09:00:00.000Z", "heapBytes": 48211344, "residentBytes": 151044096, "objects": 402113,
     "types": [{ "type": "Object", "count": 81022 }, { "type": "string", "count": 60110 }] }
   ```

   A type that only ever goes up is the leak. Behind a load balancer, ask one instance directly: each
   has its own memory.
2. **Who holds on to it?** `GET /heap/snapshot` downloads a heap snapshot. Take two some time apart,
   open Chrome's DevTools, Memory, Load, and choose Comparison: Retainers shows what keeps an object.

   ```bash
   curl -OJ -H "Authorization: Bearer $HEAP_TOKEN" https://api.example.com/heap/snapshot
   ```

Know what a snapshot costs before you ask production for one:

- **The app answers nobody while it is written**: about 5 seconds for a million objects.
- **It needs several times the heap's size in memory** for that moment. Near its limit the container
  is killed. Start with `/heap`, and give the instance more memory first if you need the snapshot.
- **It holds everything in memory**: passwords being checked, tokens, personal data. Treat the file
  like a copy of the database, delete it afterwards, and turn the routes off again.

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
