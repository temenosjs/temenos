---
"temenos": minor
"@temenosjs/better-auth": minor
---

Fixes from Pageloom's 1.10.0 report (ADR-154).

- `@temenosjs/better-auth`: Better Auth's rate limits no longer trust the `X-Forwarded-For` a client sends. The plugin hands Better Auth the address Temenos works out (`TRUST_PROXY`), so a made-up header no longer gets a fresh limit on each request, and padded headers no longer put real users in one shared bucket. New `rateLimitStorage()` for Better Auth's `rateLimit.customStorage` keeps its counters in the app's cache, shared by every instance.
- `queue.add` inside `transaction()`, with an outbox table, is now part of the transaction: the job is stored with the data, queued after the commit, retried until the queue takes it, and dropped on rollback. A queue that is down right after a commit no longer loses the job.
