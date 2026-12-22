# @temenosjs/jobs-dashboard

## 1.1.0

### Minor Changes

- dd3c652: A job dashboard: see, retry and cancel jobs, crons and failed messages in the browser (ADR-160).
  
  - New plugin `@temenosjs/jobs-dashboard`: `tmn add jobs-dashboard`, then open `/admin/jobs`: an overview, lists with search, columns and bulk actions, a board, crons in words, a page for each job, quick actions with Ctrl K, light and dark, on a phone too. Apps need no frontend build. It is closed until you say who may open it, with `password` or `allow`. Payloads are redacted like the logs.
  - New in `temenos`: `background`, the functions the dashboard is built on (`jobs`, `list`, `get`, `retry`, `remove`, `runCron`, `messages`, `retryMessage`, `discardMessage`), for an admin page or script of your own.
  - **`@temenosjs/bullmq`: a cron run that throws is now retried** (3 tries), as the guide always said and as pg-boss does. Finished cron runs no longer pile up in Redis: the last 20 finished and 1000 failed runs of each cron are kept, those started by hand too.
  - Jobs run from memory: the last 100 that failed for good are kept and counted in `temenos_jobs_failed`.
  - Queue and database plugins can offer `QueueProvider.inspect` and `OutboxStore.deadLetters`; both are optional, and the official plugins that can do so have them.

### Patch Changes

- Updated dependencies [2a0c6eb]
- Updated dependencies [3a557f5]
- Updated dependencies [dd3c652]
- Updated dependencies [c611d13]
- Updated dependencies [5fd9193]
- Updated dependencies [08d73dd]
- Updated dependencies [b8d9ba2]
- Updated dependencies [251ea14]
  - temenos@1.13.0
