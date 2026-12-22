---
"temenos": minor
"@temenosjs/jobs-dashboard": minor
"@temenosjs/bullmq": minor
"@temenosjs/pg-boss": minor
"@temenosjs/drizzle": minor
"@temenosjs/kysely": minor
"@temenosjs/prisma": minor
"@temenosjs/mongodb": minor
---

A job dashboard: see, retry and cancel jobs, crons and failed messages in the browser (ADR-160).

- New plugin `@temenosjs/jobs-dashboard`: `tmn add jobs-dashboard`, then open `/admin/jobs`. It is closed until you say who may open it, with `password` or `allow`. Payloads are redacted like the logs.
- New in `temenos`: `background`, the functions the dashboard is built on (`jobs`, `list`, `get`, `retry`, `remove`, `runCron`, `messages`, `retryMessage`, `discardMessage`), for an admin page or script of your own.
- **`@temenosjs/bullmq`: a cron run that throws is now retried** (3 tries), as the guide always said and as pg-boss does. Finished cron runs no longer pile up in Redis: the last 20 finished and 1000 failed runs of each cron are kept.
- Jobs run from memory: the last 100 that failed for good are kept and counted in `temenos_jobs_failed`.
- Queue and database plugins can offer `QueueProvider.inspect` and `OutboxStore.deadLetters`; both are optional, and the official plugins that can do so have them.
