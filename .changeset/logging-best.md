---
"temenos": minor
"@temenosjs/opentelemetry": minor
---

Logging (ADR-153). In a terminal outside production, log lines are now readable (`09:41:02.123 INFO  GET /books/12 200 3.42ms  requestId=...`, error stacks below); elsewhere they stay JSON. Choose with `createApp({ logger: { format } })` or `LOG_FORMAT`. `LOG_LEVEL` sets the level when `createApp` does not. New `logger.levels` sets a level per module, plugin or job (`{ loans: 'debug' }`), and `setLogLevel(app, level, part?)` changes a level while the app runs. Request lines: `requests: { slowMs }` writes slow requests at `warn` with `slow: true`, `requests: { sampleRate }` keeps a share of successful ones (failures are always written), `requests: false` turns them off. Plugins receive every line with `onLog` in `setup`, and `opentelemetry({ logs: true })` sends log lines to the collector as OpenTelemetry logs linked to their traces.
