# @temenosjs/opentelemetry

Shows where the time of a request goes, across your whole system, with [OpenTelemetry](https://opentelemetry.io). Every request, every call to another service, every database transaction and every job becomes a span, and the spans of one request form a trace. They go to any tool that takes OTLP: Jaeger, Grafana Tempo, Honeycomb, Datadog or a collector. You write nothing for it.

## Install

```bash
bunx temenos add opentelemetry
```

This adds the package, writes `.use(opentelemetry())` in `src/app.ts` and lists the variables in `.env.example`.

## Set it up

1. Run something that receives traces. On your machine, Jaeger does, and shows them at `http://localhost:16686`:

   ```bash
   docker run --rm -p 16686:16686 -p 4318:4318 cr.jaegertracing.io/jaegertracing/jaeger:2.23.0
   ```

2. Say who you are and where to send, in `.env`, and in your host's settings for production:

   ```bash
   OTEL_SERVICE_NAME=library-api
   OTEL_EXPORTER_OTLP_ENDPOINT=`http://localhost:4318`
   ```

   A hosted service gives you its address and a key, which goes in the headers:

   ```bash
   OTEL_EXPORTER_OTLP_ENDPOINT=https://api.honeycomb.io
   OTEL_EXPORTER_OTLP_HEADERS=x-honeycomb-team=...
   ```

## Usage

Add it before everything you want traced:

```ts
// src/app.ts
import { opentelemetry } from '@temenosjs/opentelemetry'
import { createApp } from 'temenos'
import { env } from './config/env'
import { loanRoutes } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(
    opentelemetry({
      serviceName: 'library-api',
      serviceVersion: env.GIT_SHA,
      sampleRate: 0.1, // one request in ten; leave it out to trace every one
      logs: true, // send the log lines too, each linked to its trace
    }),
  ) // first, so everything after it is traced. OTEL_EXPORTER_OTLP_ENDPOINT
  .use(loanRoutes)
```

Call a route, open Jaeger, choose `library-api` and press Find Traces. You see:

| Span | For |
|---|---|
| The request | Each request, joined to the caller's trace when the caller is a service of the system (or any caller, with `trustIncomingTrace`) |
| An outgoing call | Each call with `http`, which passes the trace on to the other service |
| `db.transaction` | Each `transaction()` |
| The job | Each run of a job |

Every line of the log gets `traceId` and `spanId`, so you can find the lines of a trace.

## Options

| Option | Default | What it does |
|---|---|---|
| `serviceName` | `OTEL_SERVICE_NAME` | The app's name in the traces |
| `serviceVersion` | none | The version that runs, to compare deploys |
| `endpoint` | `OTEL_EXPORTER_OTLP_ENDPOINT` | Where to send, over HTTP. The usual port is 4318 |
| `headers` | `OTEL_EXPORTER_OTLP_HEADERS` | Headers for the receiver, such as its key |
| `sampleRate` | `1` | The share of requests to trace: `0.1` is one in ten. A trace that begins in another service of the system follows its decision |
| `trustIncomingTrace` | `false` | Continue the trace of any caller that sends `traceparent`. Off, only calls from the system's own services (with a service token) are continued, and a request from outside starts a new trace: a visitor cannot choose the trace id or the sampling. Turn it on only when everything that can reach the app is yours |
| `logs` | `false` | Sends the log lines too |
| `exporter` | OTLP over HTTP | An exporter of your own, as in a test |

## Environment variables

| Variable | What it is |
|---|---|
| `OTEL_SERVICE_NAME` | The app's name |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Where to send traces and logs. Default `http://localhost:4318` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | A full address for traces alone |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | A full address for logs alone |
| `OTEL_EXPORTER_OTLP_HEADERS` | `name=value`, comma separated |

## When it fails

Spans are sent in the background, so a receiver that is down never slows or fails a request. What it missed is lost.

| What you see | Why | Fix |
|---|---|---|
| Nothing arrives | Wrong address, or port 4317, which is for gRPC | Use the HTTP port, 4318 |
| Only some requests arrive | `sampleRate` is below 1 | Raise it while you look for something |
| A trace stops at another service | It does not read `traceparent` | Add the plugin there too |
| A trace from your gateway or frontend is not continued | The caller has no service token, so its `traceparent` is not trusted | `trustIncomingTrace: true`, when everything in front of the app is yours |
| The last spans before a crash are missing | They were not sent yet | A normal stop sends them, a kill cannot |

The plugin does not touch the global OpenTelemetry setup, so it lives beside one your app already has.

## Testing

In tests the plugin tries to send to `localhost:4318` and loses the spans if nothing listens there. No test waits for it.

See the [tracing guide](https://temenosjs.github.io/temenos/guides/tracing). To see the time of one request in the browser, without a server for traces, add [`@temenosjs/server-timing`](https://temenosjs.github.io/temenos/reference/plugins/server-timing).
