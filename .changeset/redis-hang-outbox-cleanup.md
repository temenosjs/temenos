---
"temenos": minor
"@temenosjs/bullmq": minor
"@temenosjs/drizzle": minor
"@temenosjs/kysely": minor
"@temenosjs/prisma": minor
"@temenosjs/mongodb": minor
---

Requests no longer hang while Redis is down, and the outbox cleans up after itself (ADR-155).

- `@temenosjs/bullmq`: `queue.add` waits up to `timeout` (new option, default 2000 ms) for Redis and then throws, instead of holding the request until Redis is back. A job refused this way is not sent later, so trying again adds it once. The plugin opens one more Redis connection per instance.
- `transaction()` waits a second at most for the jobs added inside it to reach the queue, whatever the queue plugin. They are in the outbox, which hands them over once the queue answers.
- **Delivered rows are now deleted from the outbox table after 7 days.** Set `createApp({ outbox: { keep: '30d' } })` for another time, or `keep: false` to keep every row as before. Events still waiting and dead letters are never deleted. Needs the new version of the database plugin too; no migration.
