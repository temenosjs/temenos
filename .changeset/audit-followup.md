---
'temenos': patch
---

A request that was answered `408` can no longer change data: its open `transaction()` rolls back and a new one is refused. Unhandled rejections and uncaught exceptions are logged and sent to the error tracker (an uncaught exception then shuts the app down and exits with code 1). In production the app warns once when rate limits, idempotency keys or the cache are kept in memory, and `tmn doctor` has a `shared-state` check.
