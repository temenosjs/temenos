# @temenosjs/pg-boss

Runs your app's [background jobs](https://temenosjs.github.io/temenos/guides/jobs) on the Postgres you already have, with [pg-boss](https://github.com/timgit/pg-boss). Jobs survive a restart, are shared by all instances, can wait for days and are tried again when they fail. You write `job()`, `cron()` and `queue.add()`; this plugin runs them. There is no other server to run.

## Install

```bash
bunx temenos add pg-boss
```

This adds the package and writes `.use(pgBoss({ url: env.DATABASE_URL }))` in `src/app.ts`.

## Set it up

There is nothing to create. On the first start pg-boss makes its tables in a schema of its own, `pgboss`, and it updates them itself after an upgrade. Two things to check:

- The database user may create a schema (`GRANT CREATE ON DATABASE library TO app`). If yours may not, let an administrator create the `pgboss` schema and give it to that user.
- The plugin opens up to 4 connections per instance, besides your app's own. Count them in the database's `max_connections`.

## Usage

A job is a function with a name. Its `retry` says how often to try again:

```ts
// src/modules/loans/loans.jobs.ts
export const sendReminder = job(
  'send-reminder',
  async ({ loanId }: { loanId: string }) => {
    sent.push(loanId) // load the loan and send the mail here
  },
  { retry: { attempts: 5, backoff: 'exponential', delay: '1m' } },
)
```

Add one from a route or a service. It is safe in the queue before the answer goes out:

```ts
export const loanRoutes = routes('/loans').post(
  '/',
  async ({ body }) => {
    await queue.add(sendReminder, { loanId: body.loanId }, { delay: '7d' })
    return { loanId: body.loanId }
  },
  { body: t.Object({ loanId: t.String() }) },
)
```

A cron runs on a schedule, once across all instances:

```ts
export const dailyFines = cron(
  'daily-fines',
  '0 6 * * *', // every morning at 06:00
  async () => {
    sweeps.push('ran') // charge the overdue loans here
  },
  { timezone: 'Asia/Kolkata' },
)
```

Add the plugin **before** the modules that define jobs:

```ts
// src/app.ts
import { pgBoss } from '@temenosjs/pg-boss'
import { createApp } from 'temenos'
import { env } from './config/env'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(pgBoss({ url: env.DATABASE_URL }))
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
```

### Take a job back

Give it a `key`. While a job with that key waits, adding it again does nothing, and `queue.cancel` removes it:

```ts
export const keyedLoanRoutes = routes('/keyed-loans')
  .post(
    '/',
    async ({ body }) => {
      const key = `reminder:${body.loanId}` // names the job, so it can be taken back
      await queue.add(sendReminder, { loanId: body.loanId }, { delay: '7d', key })
      return { loanId: body.loanId }
    },
    { body: t.Object({ loanId: t.String() }) },
  )
  .post('/:loanId/return', async ({ params }) => {
    await queue.cancel(`reminder:${params.loanId}`) // the book is back: no reminder
    return { returned: true }
  })
```

A job can run twice, for example when an instance dies in the middle of it. Write it so that a second run does no harm: check first whether the mail was sent or the fine was charged.

## Options

| Option | Default | What it does |
|---|---|---|
| `url` | required | The address of the Postgres database |
| `schema` | `pgboss` | The schema its tables are in |
| `max` | `4` | Database connections per instance |
| `pollSeconds` | `2` | How often it looks for new jobs, so a job starts within about this time |

It reads no environment variables of its own.

## When it fails

| What happens | What the plugin does |
|---|---|
| A job throws | Tries it again by its `retry` (3 tries when it says nothing). After the last try it is kept as failed and `onFailure` runs |
| The database is down at the start | The app does not start |
| The database goes down later | `queue.add` throws. `/ready` answers `503` until it is back |
| An instance dies during a job | Another runs it again |
| The app stops | No new jobs are taken, and running ones get up to 25 seconds to finish |

See, retry and cancel jobs in the browser with [`@temenosjs/jobs-dashboard`](https://temenosjs.github.io/temenos/reference/plugins/jobs-dashboard).

## Testing

`testApp()` records jobs and runs none, so tests need no server. Look at them with `t.queue`, and run them when you want:

```ts
it('reminds the member a week later', async () => {
  const t = testApp(app) // jobs are recorded, not run: no queue server needed
  await t.as('asha').loans.post({ loanId: 'loan-1' })

  expect(t.queue.scheduled(sendReminder)).toHaveLength(1)
  await t.queue.run(sendReminder) // run them now
  await t.stop()
})
```

See the [jobs guide](https://temenosjs.github.io/temenos/guides/jobs).
