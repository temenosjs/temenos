# Tracing

With a tracing plugin installed, Temenos JS records where each request spends its time and passes the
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
| A request | server | `GET /loans/:id` | Continues the trace of a calling service of the system (a call with a service token), or starts one. Carries `http.route`, `url.path` (with hidden route parameters replaced, as in the log) and `http.response.status_code`. A `4xx` is not an error; an unexpected error that became a `5xx` is recorded on it. |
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
| `logs` | `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, or `OTEL_EXPORTER_OTLP_ENDPOINT` + `/v1/logs` | off |

- Spans are sent in batches and flushed when the app stops.
- `sampleRate` (0 to 1) decides for requests that start a trace; a call from another service of
  the system follows that service's decision.
- A `traceparent` sent by anyone else is not followed: a visitor would choose the trace id, switch
  sampling on or off for their requests, and have their `tracestate` passed on to your services.
  Such a request starts a new trace. When everything that can reach the app is yours (a gateway or
  a mesh that starts the traces), `trustIncomingTrace: true` continues every caller's trace.
- An error recorded on a span is the cleaned copy the logger and the error tracker get: no secret
  values, no database row values, no values a query ran with.
- It does **not** register a global OpenTelemetry SDK, so it does not collide with one your app
  already runs. It also does not install the automatic instrumentation of other libraries.
- `exporter` takes your own span exporter (to print spans, or to test); spans are then exported at once.
- `logs: true` also sends the app's log lines to the collector as OpenTelemetry logs: the message
  is the body, the level the severity, the line's span its context (so the backend links each log
  to its trace), and every other field an attribute. An error field also fills `exception.type`,
  `exception.message` and `exception.stacktrace`. Lines are sent at the app's log level, already
  redacted, in batches, and are still written to standard output. `logs: { endpoint }` names the
  address; `logs: { exporter }` takes your own log record exporter.

## Server timing

To see where one request's time goes without a tracing backend, `@temenosjs/server-timing` adds a
[`Server-Timing`](https://developer.mozilla.org/docs/Web/HTTP/Headers/Server-Timing) header to
every response. The browser's network panel shows it in the request's Timing tab.

```bash
tmn add server-timing     # or: bun add @temenosjs/server-timing
```

```ts
import { serverTiming } from '@temenosjs/server-timing'

export const app = createApp()
  .use(serverTiming()) // before your modules: routes added earlier are not timed
  .use(loanModule)
```

```
server-timing: request;dur=0.105, transform;dur=0.145, beforeHandle;dur=0.047, handle;dur=12.8, afterHandle;dur=0.008, mapResponse;dur=0.012, total;dur=13.2
```

| Option | Default | |
|---|---|---|
| `enabled` | on, except when `NODE_ENV` is `production` | When off, nothing is registered: requests cost nothing extra. |
| `allow` | every request | `false`, or `({ request, path, user }) => boolean`, asked as the response is written. A function that throws or returns anything but `true` (a promise too) means no header. |
| `trace` | every phase and `total` | `{ parse: false, total: false }` leaves entries out. |
| `hooks` | `false` | `true` also lists each hook inside a phase, as `beforeHandle.2.resolve`. |

- Durations are in milliseconds. A phase with no hooks for that route is left out.
- The header tells anyone how long your code takes. To use it in production, turn it on and limit
  it: `serverTiming({ enabled: true, allow: ({ user }) => user?.role === 'admin' })`.
- It works alongside `@temenosjs/opentelemetry`: the header shows one request, traces show the
  whole system.

## In tests

`testApp` has no tracing unless you add it. To assert on spans, give the app an OpenTelemetry
`InMemorySpanExporter`: `opentelemetry({ exporter })`.

## Writing a tracing plugin

A plugin provides the `Tracing` contract (`startRequest`, `span`, `inject`, `active`). With no
provider installed core does no tracing work at all.

`startRequest()` gets the request's `headers` only for a call from another service of the system.
For any other caller `headers` is empty and the request's headers are in `unverifiedHeaders`: read
those only when the app said its callers are trusted.

`span()` may get `headers` in its options: the headers of a message being handled. The span then
continues the trace in those headers (`traceparent`) instead of the current one, and runs in its
own context, so one message's trace never leaks into the next.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Nothing arrives at the collector | No endpoint set, so it sends to `localhost:4318` | Set `OTEL_EXPORTER_OTLP_ENDPOINT` |
| Spans appear but are not joined to the caller's trace | The caller sends no `traceparent`, or it is not a service of the system (no service token) | Call through `service()`, or set `trustIncomingTrace: true` when everything in front of the app is yours |
| The last spans before a crash are missing | They were still in the batch | A normal stop flushes; a kill does not |
| No `Server-Timing` header | `NODE_ENV=production`, `allow` said no, or the routes were added before `serverTiming()` | `enabled: true`; check `allow`; `.use(serverTiming())` before the modules |
