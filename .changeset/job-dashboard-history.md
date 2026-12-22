---
"temenos": minor
"@temenosjs/jobs-dashboard": minor
"@temenosjs/pg-boss": minor
"@temenosjs/bullmq": minor
"@temenosjs/better-auth": patch
---

The job dashboard shows whether failures are getting worse: how many jobs finished and failed in each half hour of the last day (ADR-164).

- New in `temenos`: `background.history({ job, hours })`, for a page of your own. Queue plugins offer it with the optional `JobInspector.history`; pg-boss, BullMQ and jobs run from memory have it, SQS and RabbitMQ do not.
- `@temenosjs/bullmq`: workers now keep two small counts a minute for each job name in Redis, for a day.
- A new overview: the last day as a chart, failures grouped by what went wrong with one button to run a whole group again, and a line for every job with its day, how much went well and what it has in the queue.
- The board fits a laptop screen and shows more of each error; the buttons of a list stay in sight when the table is wider than the screen; crons and the page of a job show their last day.
- In both dashboards, messages appear at the bottom right, where they cover no button.
