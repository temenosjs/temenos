---
"temenos": minor
---

Your own metrics on `/metrics` (ADR-120): `metrics.counter`, `metrics.gauge` and `metrics.histogram` with typed labels, checked names, a cap of 1,000 label sets per metric, and `histogram.time(fn)`. `resetMetrics()` in `temenos/testing` clears the values between tests.
