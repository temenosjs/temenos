# Tracing

With a tracing plugin installed, Temenos records where each request spends its time and passes the
trace on to the services it calls. You write nothing in your modules.

```bash
tmn add opentelemetry     # or: bun add @temenosjs/opentelemetry
```

```ts
import { opentelemetry } from '@temenosjs/opentelemetry'

export const app = createApp()
  .use(opentelemetry({ serviceName: 'library-api' })) // add it first, so nothing runs before it
  .use(loanModule)
```

## What is traced

| Span | Kind | Name | Notes |
|---|---|---|---|
| A request | server | `GET /loans/:id` | Continues the caller's trace from the `traceparent` header, or starts one. Carries `http.route`, `url.path` and `http.response.status_code`. A `4xx` is not an error; an unexpected error that became a `5xx` is recorded on it. |
| An outgoing `http` call | client | `HTTP GET` | One per try, so a retry is its own span. Sends `traceparent` on, so the next service joins the trace. The URL has no query string (it can hold tokens). |
| A `transaction()` | internal | `db.transaction` | Nested ones (savepoints) appear inside the outer one. A throw is recorded. |
| A job run | consumer | `job send-reminder` | A job starts a trace of its own: the trace is not carried through the queue. |

Log lines written while a span is current carry `traceId` and `spanId`, so a log search leads to the
trace and the other way round.

Not traced yet: mail, SMS, storage, cache and event listeners (they show up as time inside the
request), and the trace across a queue.

## OpenTelemetry

`@temenosjs/opentelemetry` sends spans over OTLP/HTTP to any collector or backend that accepts it
(Jaeger, Grafana Tempo, Honeycomb, the OpenTelemetry Collector). Settings come from the standard
variables, or from the options:

| Option | Variable | Default |
|---|---|---|
| `serviceName` | `OTEL_SERVICE_NAME` | `temenos-app` |
| `endpoint` | `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, or `OTEL_EXPORTER_OTLP_ENDPOINT` + `/v1/traces` | `http://localhost:4318/v1/traces`, with a warning |
| `headers` | `OTEL_EXPORTER_OTLP_HEADERS` (`key=value,key=value`) | none |
| `sampleRate` | | `1` (every request) |
| `serviceVersion`, `exporter` | | none |

- Spans are sent in batches and flushed when the app stops.
- `sampleRate` (0 to 1) decides for requests that start a trace; a request that arrives with a
  `traceparent` follows the caller's decision.
- It does **not** register a global OpenTelemetry SDK, so it does not collide with one your app
  already runs. It also does not install the automatic instrumentation of other libraries.
- `exporter` takes your own span exporter (to print spans, or to test); spans are then exported at once.

## In tests

`testApp` has no tracing unless you add it. To assert on spans, give the app an OpenTelemetry
`InMemorySpanExporter`: `opentelemetry({ exporter })`.

## Writing a tracing plugin

A plugin provides the `Tracing` contract (`startRequest`, `span`, `inject`, `active`). With no
provider installed core does no tracing work at all.

`span()` may get `headers` in its options: the headers of a message being handled. The span then
continues the trace in those headers (`traceparent`) instead of the current one, and runs in its
own context, so one message's trace never leaks into the next.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Nothing arrives at the collector | No endpoint set, so it sends to `localhost:4318` | Set `OTEL_EXPORTER_OTLP_ENDPOINT` |
| Spans appear but are not joined to the caller's trace | The caller sends no `traceparent` | Make the caller (or its proxy) propagate W3C trace context |
| The last spans before a crash are missing | They were still in the batch | A normal stop flushes; a kill does not |
