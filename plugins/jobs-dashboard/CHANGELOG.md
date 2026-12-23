# @temenosjs/jobs-dashboard

## 1.2.1

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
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

## 1.2.0

### Minor Changes

- b24128c: The job dashboard shows whether failures are getting worse: how many jobs finished and failed in each half hour of the last day (ADR-164).
  
  - New in `temenos`: `background.history({ job, hours })`, for a page of your own. Queue plugins offer it with the optional `JobInspector.history`; pg-boss, BullMQ and jobs run from memory have it, SQS and RabbitMQ do not.
  - `@temenosjs/bullmq`: workers now keep two small counts a minute for each job name in Redis, for a day.
  - A new overview: the last day as a chart, failures grouped by what went wrong with one button to run a whole group again, and a line for every job with its day, how much went well and what it has in the queue.
  - The board fits a laptop screen and shows more of each error; the buttons of a list stay in sight when the table is wider than the screen; crons and the page of a job show their last day.
  - In both dashboards, messages appear at the bottom right, where they cover no button.

### Patch Changes

- 9e92619: The user dashboard has new sign-in pages (ADR-165). They look like the rest of the dashboard and cover what your Better Auth config has: passkeys, a code or link by mail, two-factor by app, mail or backup code, a trusted device, and "Forgot password?" with its own page for a new one.
  
  Fixed: the link in "Send password reset mail" ended on an error page unless the app built its own address from the token.
  
  Both dashboards bring their own font (Inter), so they look the same on every computer, and the text of buttons, labels and rows sits in the middle.
  
  The page Authentication shows how many people use each method and the settings for sign-up, passwords and sessions. A user's page shows when they were last seen.
- b24128c: The tables of the job dashboard and the user dashboard have a border all around, so they stand apart from what is beside them.
- Updated dependencies [54e1b05]
- Updated dependencies [b24128c]
  - temenos@1.14.0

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
