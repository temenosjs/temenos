# @temenosjs/bullmq

A durable job queue on Redis (BullMQ) for Temenos `job()` and `queue`.

```bash
bun add @temenosjs/bullmq
```

```ts
import { bullmq } from '@temenosjs/bullmq'

export const app = createApp().use(bullmq()).use(loanModule) // REDIS_URL
```

- Options: `url` (default `REDIS_URL`), `prefix` (default `bull`), `concurrency` (default 5), `process` (default `true`; `false` adds jobs without running them, for an API whose jobs a separate worker app runs).
- `timeout` (default 2000 ms): how long `queue.add` waits while Redis is away before it throws, so a request never hangs. A job refused this way is not sent later. Inside `transaction()` with an outbox table the job is kept and added once Redis is back. Workers wait for Redis and carry on.
- Retries use the job's policy (`job(name, handler, { retry })`); delivery is at least once.
- A job whose worker died while running it (a crash, a kill) runs again; that is not a try. After a second such death BullMQ fails it for good without running it, and the job's `onFailure` runs with the error `job stalled more than allowable limit`.
- A job's `key` is its BullMQ id: a repeated `add` with a key that still exists is ignored; `cancel(key)` removes the waiting job.
- Add it before the modules that define jobs.

See the [jobs guide](https://temenosjs.github.io/temenos/guides/jobs).
