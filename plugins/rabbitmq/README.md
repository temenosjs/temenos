# @temenosjs/rabbitmq

Runs your app's [background jobs](https://temenosjs.github.io/temenos/guides/jobs) on [RabbitMQ](https://www.rabbitmq.com). Jobs survive a restart, are shared by all instances and are tried again when they fail. You write `job()` and `queue.add()`; this plugin sends and receives the messages.

Choose it when you already run RabbitMQ. If you are free to choose, [`@temenosjs/pg-boss`](https://temenosjs.github.io/temenos/reference/plugins/pg-boss) and [`@temenosjs/bullmq`](https://temenosjs.github.io/temenos/reference/plugins/bullmq) can also take jobs back and show them in the dashboard.

## Install

```bash
bunx temenos add rabbitmq
```

This adds the package and `amqplib`, writes `.use(rabbitmq())` in `src/app.ts` and lists `RABBITMQ_URL` in `.env.example`.

## Set it up

1. Run RabbitMQ. On your machine, with its own page at `http://localhost:15672` (user and password `guest`):

   ```bash
   docker run --rm -p 5672:5672 -p 15672:15672 rabbitmq:4-management
   ```

2. Put its address in `.env`, and in your host's settings for production. `amqps://` is TLS:

   ```bash
   RABBITMQ_URL=amqp://guest:guest@localhost:5672
   ```

The plugin makes its queues itself, one per job, named `temenos.send-reminder`. They are durable: they survive a restart of RabbitMQ. The user in the address needs the rights to configure, write and read names that begin with `temenos`.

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
import { rabbitmq } from '@temenosjs/rabbitmq'
import { createApp } from 'temenos'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(rabbitmq()) // RABBITMQ_URL
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
```

### What works differently

- **A job cannot be taken back.** `queue.cancel` throws, because RabbitMQ has no way to find one waiting message. Let the job check whether it is still needed when it runs.
- **`cron()` runs on a timer** in each instance, with a lock in your database so that only one of them does the work. That needs a database plugin.
- **Delays are accurate to about a second.** A delayed job waits in a row of extra queues, which you will see in RabbitMQ's page.

A job can run twice, for example when an instance dies in the middle of it. Write it so that a second run does no harm: check first whether the mail was sent or the fine was charged.

## Options

| Option | Default | What it does |
|---|---|---|
| `url` | `RABBITMQ_URL` | The address of RabbitMQ |
| `prefix` | `temenos` | The first part of every queue's name. Use one per app when several share a server |
| `concurrency` | `5` | How many jobs one instance runs at a time |

## Environment variables

| Variable | What it is |
|---|---|
| `RABBITMQ_URL` | The address, with user and password, unless `url` is given |

## When it fails

| What happens | What the plugin does |
|---|---|
| A job throws | Tries it again by its `retry` (3 tries when it says nothing). After the last try `onFailure` runs and the message is rejected. To keep it, set a dead-letter exchange in RabbitMQ |
| RabbitMQ is down at the start | The app does not start |
| RabbitMQ goes down later | The plugin connects again by itself. `/ready` answers `503` until then |
| An instance dies during a job | RabbitMQ gives it to another |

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

The plugin still wants an address when the app is made, so set `RABBITMQ_URL=amqp://localhost:5672` in `.env.test`, which `bun test` reads. Nothing has to run there.

See the [jobs guide](https://temenosjs.github.io/temenos/guides/jobs).
