# @temenosjs/sequelize

## 1.1.0

### Minor Changes

- 6789286: Three more database plugins (ADR-183). `@temenosjs/mikro-orm` (Postgres) makes `orm.em` the entity manager of the current request and of the open `transaction()`. `@temenosjs/sequelize` (Sequelize 6, Postgres) makes models and `db.query()` join `transaction()` by themselves. `@temenosjs/dynamodb` sends the writes of a `transaction()` together at its end, all or none, and keeps events, files, the audit log and cron locks in one table; `testApp({ database: 'rollback' })` cannot work on it and says so. Add one with `tmn add mikro-orm`, `tmn add sequelize` or `tmn add dynamodb`.
- af9560a: The log now says what makes an app slow (ADR-191). On by default, at `warn`: a query over 500 ms, a request that runs the same query 10 times or more (N+1), and an event loop blocked for 200 ms or longer, with the request or job that did it. Values never appear in a logged statement. Change or turn off with `createApp({ logger: { queries, blockedMs } })`. Every database plugin reports its queries; for a client of your own there is `queryStarted()`. New on `/metrics`: `temenos_db_query_duration_seconds`, `temenos_db_slow_queries_total`, `temenos_db_repeated_queries_total`, `temenos_event_loop_delay_seconds` and `temenos_event_loop_blocked_total`, with dashboard panels and two alerts.
  
  `cache.wrap()` computes a missing key once per instance, however many callers ask at that moment, and a `cache.delete()` during that computation is no longer undone by it.
  
  To find a memory leak: `createApp({ ops: { heap: true } })` with `HEAP_TOKEN` serves `/heap` (live objects by type) and `/heap/snapshot` (for Chrome's DevTools). Off by default, and never reachable through `apiProxy()` or `@temenosjs/gateway`.
  
  New guide: a production checklist, with backups, indexes and rolling back a deploy.

### Patch Changes

- f8034bb: The framework is called Temenos JS now, in the docs, READMEs, `llms.txt`, the AI kit and the messages of `tmn` (ADR-193). Packages, commands, imports, and the names of alerts, metrics and message headers stay the same, so there is nothing to change in an app.
- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0
