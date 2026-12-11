---
'temenos': minor
---

New `job(name, handler, { retry })` and `queue.add(job, payload, { at, delay, key })` / `queue.cancel(key)`.
A job handler throws to be retried (default 3 tries, exponential backoff); with no queue provider
jobs run from memory, with a production warning. The `Queue` contract's `add` and `process` accept
the job's `retry` policy, and `testApp`'s `t.queue.scheduled()` and `run()` accept what `job()` returns.
