# @temenosjs/bullmq

Runs your app's [background jobs](https://temenosjs.github.io/temenos/guides/jobs) on Redis with [BullMQ](https://bullmq.io). Jobs survive a restart, are shared by all instances, can wait for days and are tried again when they fail. You write `job()`, `cron()` and `queue.add()`; this plugin runs them.

If you have Postgres and no Redis, [`@temenosjs/pg-boss`](https://temenosjs.github.io/temenos/reference/plugins/pg-boss) does the same without another server.

## Install

```bash
bunx temenos add bullmq
```

This adds the package, writes `.use(bullmq())` in `src/app.ts` and lists `REDIS_URL` in `.env.example`.

## Set it up

1. Run Redis. On your machine:

   ```bash
   docker run --rm -p 6379:6379 redis:7
   ```

2. Put its address in `.env`, and in your host's settings for production:

   ```bash
   REDIS_URL=redis://localhost:6379
   ```

3. In production, let Redis keep its data on disk (`appendonly yes`) and never throw keys away (`maxmemory-policy noeviction`). Otherwise jobs can vanish.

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
import { bullmq } from '@temenosjs/bullmq'
import { createApp } from 'temenos'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(bullmq()) // REDIS_URL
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

### Jobs in a process of their own

Heavy jobs can run apart from the API, so they never slow a request down:

```ts
// the API adds jobs and runs none
export const api = createApp()
  .use(bullmq({ process: false }))
  .use(sendReminder)
  .use(loanRoutes)

// a second app, with the same jobs, runs them
export const worker = createApp()
  .use(bullmq({ concurrency: 20 }))
  .use(sendReminder)
```

Both need the same Redis and the same `prefix`.

## Options

| Option | Default | What it does |
|---|---|---|
| `url` | `REDIS_URL` | The address of Redis |
| `prefix` | `bull` | Put before every key, so several apps can share one Redis |
| `concurrency` | `5` | How many jobs one instance runs at a time |
| `process` | `true` | `false` adds jobs and runs none, for an API with a separate worker |
| `timeout` | `2000` | How long `queue.add` waits while Redis is away, in ms, before it throws |

## Environment variables

| Variable | What it is |
|---|---|
| `REDIS_URL` | The address of Redis, unless `url` is given |

## When it fails

| What happens | What the plugin does |
|---|---|
| A job throws | Tries it again by its `retry` (3 tries when it says nothing). After the last try it is kept as failed and `onFailure` runs |
| Redis is down at the start | The app does not start |
| Redis goes down later | `queue.add` throws after `timeout`, so a request never hangs, and that job is not sent later. Inside `transaction()` with an outbox table it is kept and added once Redis is back. Workers wait and carry on. `/ready` answers `503` |
| An instance dies during a job | Another runs it again. After a second death it is failed for good, and `onFailure` gets `job stalled more than allowable limit` |

See, retry and cancel jobs in the browser with [`@temenosjs/jobs-dashboard`](https://temenosjs.github.io/temenos/reference/plugins/jobs-dashboard). A job's name may not contain `:`.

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

The plugin still wants an address when the app is made, so set `REDIS_URL=redis://localhost:6379` in `.env.test`, which `bun test` reads. Nothing has to run there.

See the [jobs guide](https://temenosjs.github.io/temenos/guides/jobs).
