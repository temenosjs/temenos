---
"temenos": patch
"@temenosjs/opentelemetry": patch
---

`ErrorBody` (the body of a documented error) is exported, so a `.d.ts` can be written for exported routes that use `errors`. Before, a plugin or service built with `declaration: true` failed with TS2883 (ADR-097). `SpanOptions` has an optional `headers`: a `Tracing` provider's `span()` then continues the trace in a message's headers instead of the current one, in its own context, so one message's trace never leaks into the next (ADR-101). `@temenosjs/opentelemetry` supports it.
