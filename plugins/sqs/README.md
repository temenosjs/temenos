# @temenosjs/sqs

Runs your app's [background jobs](https://temenosjs.github.io/temenos/guides/jobs) on [Amazon SQS](https://aws.amazon.com/sqs/). Jobs survive a restart, are shared by all instances and are tried again when they fail, with no server for you to run. You write `job()` and `queue.add()`; this plugin sends and receives the messages.

## Install

```bash
bunx temenos add sqs
```

This adds the package and AWS's SQS client, writes `.use(sqs())` in `src/app.ts` and lists `AWS_REGION` in `.env.example`.

## Set it up

1. Let the app use SQS. On AWS, give the role it runs as this policy, with your region and account number. Elsewhere, make an IAM user with it:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": [
           "sqs:CreateQueue", "sqs:GetQueueUrl", "sqs:GetQueueAttributes",
           "sqs:SendMessage", "sqs:ReceiveMessage", "sqs:DeleteMessage"
         ],
         "Resource": "arn:aws:sqs:ap-south-1:123456789012:temenos-*"
       },
       { "Effect": "Allow", "Action": "sqs:ListQueues", "Resource": "*" }
     ]
   }
   ```

2. Say which region. On AWS the credentials come from the role. Elsewhere set the user's key too:

   ```bash
   AWS_REGION=ap-south-1
   AWS_ACCESS_KEY_ID=AKIA...
   AWS_SECRET_ACCESS_KEY=...
   ```

Each job gets a queue of its own, `temenos-send-reminder`, made the first time it is used. If your team creates queues itself, set `create: false`, make them with a visibility timeout of at least 300 seconds, and leave `sqs:CreateQueue` out.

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
import { sqs } from '@temenosjs/sqs'
import { createApp } from 'temenos'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(sqs({ region: 'ap-south-1' })) // credentials from the usual AWS places
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
```

### What works differently

- **A job cannot be taken back.** `queue.cancel` throws, because SQS has no way to find one waiting message. Let the job check whether it is still needed when it runs.
- **`cron()` runs on a timer** in each instance, with a lock in your database so that only one of them does the work. That needs a database plugin.
- **Long delays are handed on.** SQS holds a message for 15 minutes at most. The plugin sends a longer wait again each time, so `delay: '7d'` works and costs a few requests an hour.

A job can run twice, for example when an instance dies in the middle of it. Write it so that a second run does no harm: check first whether the mail was sent or the fine was charged.

## Options

| Option | Default | What it does |
|---|---|---|
| `region` | `AWS_REGION` | The AWS region |
| `endpoint` | Amazon's | Another address, for an emulator such as ElasticMQ |
| `prefix` | `temenos-` | Put before every queue's name. Use one per app and environment |
| `create` | `true` | Makes a queue when it is missing |
| `concurrency` | `5` | How many jobs one instance runs at a time |
| `visibilityTimeout` | `300` | How long a job may run, in seconds, before SQS gives it to another instance |
| `waitSeconds` | `20` | How long a request for messages waits for one. Longer means fewer requests to pay for |

## Environment variables

The AWS client reads the usual ones: `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, or the role of the machine.

## When it fails

| What happens | What the plugin does |
|---|---|
| A job throws | Tries it again by its `retry` (3 tries when it says nothing). After the last try `onFailure` runs. To keep the message, set a dead-letter queue on the queue in AWS |
| A job runs longer than `visibilityTimeout` | SQS gives it to another instance as well. Raise the number, or split the job |
| `the queue '...' does not exist` | `create` is `false` and nobody made it: create it |
| `AccessDenied` | The policy does not cover the queue's name: compare it with `prefix` |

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

The AWS client still wants a region when the app is made, so set `AWS_REGION=ap-south-1` in `.env.test`, which `bun test` reads.

See the [jobs guide](https://temenosjs.github.io/temenos/guides/jobs).
