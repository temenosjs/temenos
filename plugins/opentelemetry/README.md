# @temenosjs/opentelemetry

Traces a Temenos app with OpenTelemetry and sends the spans over OTLP/HTTP (Jaeger, Grafana Tempo, Honeycomb, any collector).

```bash
tmn add opentelemetry     # or: bun add @temenosjs/opentelemetry
```

```ts
import { opentelemetry } from '@temenosjs/opentelemetry'

export const app = createApp().use(opentelemetry({ serviceName: 'library-api' })).use(loanModule)
```

- Traced with nothing to write: every request (server span, continues `traceparent`), every outgoing `http` call (client span, sends `traceparent`), every `transaction()` and every job run. Log lines carry `traceId` and `spanId`.
- Settings: `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT` (or `_TRACES_ENDPOINT`), `OTEL_EXPORTER_OTLP_HEADERS`, or the options `serviceName`, `endpoint`, `headers`, `sampleRate`, `serviceVersion`, `exporter`.
- No global SDK is registered, so it coexists with one your app already runs.

See the [tracing guide](https://temenosjs.github.io/temenos/guides/tracing).
