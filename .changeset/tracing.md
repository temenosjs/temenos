---
'temenos': minor
'@temenosjs/opentelemetry': minor
---

New `Tracing` contract: with a provider installed, core records a span for each request, outgoing `http` call (and sends `traceparent` on), `transaction()` and job run, and log lines carry `traceId` and `spanId`. `@temenosjs/opentelemetry` provides it over OTLP/HTTP. `tmn add opentelemetry`.
