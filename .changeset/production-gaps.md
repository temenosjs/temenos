---
'temenos': minor
'@temenosjs/drizzle': minor
'@temenosjs/kysely': minor
'@temenosjs/prisma': minor
'@temenosjs/typeorm': minor
'@temenosjs/mongodb': minor
'@temenosjs/mongoose': minor
'@temenosjs/mikro-orm': minor
'@temenosjs/sequelize': minor
'@temenosjs/dynamodb': minor
'@temenosjs/gateway': patch
---

The log now says what makes an app slow (ADR-191). On by default, at `warn`: a query over 500 ms, a request that runs the same query 10 times or more (N+1), and an event loop blocked for 200 ms or longer, with the request or job that did it. Values never appear in a logged statement. Change or turn off with `createApp({ logger: { queries, blockedMs } })`. Every database plugin reports its queries; for a client of your own there is `queryStarted()`. New on `/metrics`: `temenos_db_query_duration_seconds`, `temenos_db_slow_queries_total`, `temenos_db_repeated_queries_total`, `temenos_event_loop_delay_seconds` and `temenos_event_loop_blocked_total`, with dashboard panels and two alerts.

`cache.wrap()` computes a missing key once per instance, however many callers ask at that moment, and a `cache.delete()` during that computation is no longer undone by it.

To find a memory leak: `createApp({ ops: { heap: true } })` with `HEAP_TOKEN` serves `/heap` (live objects by type) and `/heap/snapshot` (for Chrome's DevTools). Off by default, and never reachable through `apiProxy()` or `@temenosjs/gateway`.

New guide: a production checklist, with backups, indexes and rolling back a deploy.
