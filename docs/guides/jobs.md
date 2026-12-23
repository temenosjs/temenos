# Background jobs

A job is work that should not make the request wait: sending a reminder, rebuilding a report,
calling a slow service. A route adds the job; a worker runs it, and runs it again if it fails.

## Define a job

```ts include=snippets/jobs/jobs.ts#job
```

The handler's parameter is the payload type, so `queue.add(sendReminder, { loanId })` is checked.
The payload is JSON: use ISO strings for dates. Add the job to the app with `.use()`, in the
module's service file or in `app.ts`. Job names are lower-case words joined by dots or dashes and
must be unique in the app.

`tmn gen job send-reminder --module loans` writes a job like this at the end of the module's service
file and adds its `.use()` for you.

## Add and cancel

```ts include=snippets/jobs/jobs.ts#add
```

`queue.add(job, payload, { at, delay, key })` runs the job at a time (`at`), or after a wait
(`delay: '30s'`), or as soon as a worker is free. `key` names the job so `queue.cancel(key)`
removes it while it waits (a job that already started is not stopped).

Inside `transaction()`, with an outbox table (`outboxTable()` in the schema and
`drizzle(db, { outbox })`), `queue.add` **is part of the transaction**: the job is written with
your data, added to the queue when the transaction commits, and dropped if it rolls back. If the
queue is down at that moment (Redis restarting), the job waits in the outbox and is retried until
the queue takes it, so a commit never loses a job. `transaction()` returns once the job is queued
(or kept for a retry), so a test sees it in `t.queue` straight away. A queue that does not answer
holds it for a second at most: the request goes on, and the job follows once the queue is back.

```ts
await transaction(async () => {
  const [loan] = await db.insert(loans).values(input).returning()
  await queue.add(sendReminder, { loanId: String(loan.id) }, { delay: '7d' })
})
```

Outside a transaction, or without an outbox table, `queue.add` adds the job at once, and an error
reaches the caller (inside a transaction it then rolls the data back too). While Redis is away,
`bullmq()` waits up to `timeout` (2000 ms) for it and then `queue.add` throws; the job is not sent
later, so it is safe to try again.

## Retries

When a handler throws, the job is tried again. The default is 3 tries, waiting 10 s and then 20 s.
Change it per job:

```ts
job('send-reminder', handler, { retry: { attempts: 5, backoff: 'exponential', delay: '1m' } })
```

`attempts` counts every try, the first included. `backoff: 'fixed'` waits `delay` each time;
`'exponential'` doubles it. After the last try the job is failed and stays in the queue,
where the [job dashboard](./jobs-dashboard.md) shows it and can run it again. Delivery is **at least once**: a job can run again after a crash, so make the
handler safe to repeat.

### When the last try fails

`onFailure` runs once, when the last try has thrown, with the payload and that error. Use it to
mark the work as failed for good, refund, or tell someone:

```ts
export const renderBatch = job(
  'render-batch',
  async (p: { batchId: string }) => batchService.render(p.batchId),
  {
    retry: { attempts: 3 },
    onFailure: (p, error) => batchService.markFailed(p.batchId, error.message),
  },
)
```

It runs in the worker, in the tenant the job was added in, before the queue records the job as
failed; the log shows `job failed for good`. An error it throws is logged and changes nothing
else. A crash between the last try and `onFailure` skips it, so keep a cleanup for work that can
stay half done. The official queue plugins tell the framework which try they run (as does the
in-memory queue); a third-party queue that does not never calls `onFailure`.

### The tenant of a job

In a [multi-tenant app](multi-tenancy.md) a job runs in the tenant it was added in. The tenant is
stored beside the payload, and it comes from the request or job that called `queue.add`, never from
the payload: the keys `$temenosTenant`, `$temenosPayload` and `$temenosSig` are removed from a
payload before it is stored.

When the app has a `SERVICE_SECRET` (any long random value, at least 32 characters; a single app may
set it too), the tenant is signed together with the job's name and the payload. A job that names a
tenant without a valid signature does not run: it fails, the log says `job refused`, and
`onFailure` is not called. So someone who can write to the queue's store but does not hold the
secret cannot choose the tenant a job runs in. Without `SERVICE_SECRET` nothing is signed and the
stored tenant is used as it is, so treat the queue's store (Redis, the jobs table) like your data.
A job with no tenant runs with none, signed or not.

**Upgrading with jobs in the queue.** Jobs added by a version that did not sign yet carry a tenant
and no signature, so with `SERVICE_SECRET` set they would fail after the upgrade. For that window
set `JOBS_UNSIGNED_TENANT_UNTIL` to a time shortly after your last delayed job of the old version is
due (ISO 8601, at most 31 days ahead, such as `2027-01-31T00:00:00Z`): until then such jobs run in
their stored tenant and each logs a warning; after it they fail. A wrong signature is never let
through. During a rolling deploy, an instance still on the older version runs a signed job as
before; its handler sees one extra key, `$temenosSig`, in an object payload, and a payload that is
not an object (a string, a list) arrives wrapped, so update the workers before the instances that
add such jobs.

**When a worker dies mid-job.** A worker that crashes or is killed while it runs a job (out of
memory, a deploy that does not wait) leaves the job half run. The queue runs it again later; that is
not counted as a try. With `@temenosjs/bullmq`, a job whose worker died twice (BullMQ's stall
limit) is failed for good without running it again, whatever tries are left. `onFailure` still
runs then, once, on the worker that finds it, with the error `job stalled more than allowable
limit` (ADR-142). A queue plugin reports that case with `{ attempt, gaveUp: error }` (see
`JobRun`): the framework skips the handler and runs only `onFailure`.

## Scheduled work (cron)

```ts include=snippets/jobs/jobs.ts#cron
```

`cron(name, expression, handler, { timezone })` runs on a schedule, **once across all instances**.
The expression has 5 fields (minute, hour, day, month, weekday), or 6 with seconds first; the
time zone is an IANA name and defaults to UTC. A bad expression or time zone fails when the file
loads. Add it with `.use()`.

- **With a queue plugin** (`@temenosjs/pg-boss`, `@temenosjs/bullmq`) the queue schedules it: one run
  per occurrence, retried like a job (3 tries) if it throws. BullMQ keeps the last 20 finished runs and
  the last 1000 failed ones of each cron.
- **With a queue plugin that has no scheduler** (`@temenosjs/sqs`, `@temenosjs/rabbitmq`) it works as below: the timer and lock.
- **Without one**, each instance keeps a timer and takes a Postgres advisory lock for the
  occurrence: one instance runs it, the others skip. The lock is kept a few seconds past the
  occurrence (5 s, or until just before the next occurrence for a cron that runs more often) so a
  server whose clock is slightly behind does not run it again, so keep server clocks in sync. A run longer than the interval makes the next occurrence skip. It needs the
  database plugin; with none, every instance runs every occurrence (a warning is logged once).
  This path has no retry: a failure is logged and the next occurrence runs as usual.
- Handlers are safe-to-repeat code too: an occurrence can run twice if an instance crashes mid-run.

In tests `t.queue.cron` lists the schedules and `await t.queue.run('daily-fines')` runs one.

## Choose a queue

| Provider | What it needs | Notes |
|---|---|---|
| `@temenosjs/pg-boss` | your Postgres | Durable, shared by all instances, no Redis |
| `@temenosjs/bullmq` | Redis (`REDIS_URL`) | Durable, shared by all instances; for apps that already run Redis |
| `@temenosjs/sqs` | AWS (`AWS_REGION`, credentials) | Durable, shared by all instances; for apps on AWS. No cancel by key |
| `@temenosjs/rabbitmq` | RabbitMQ (`RABBITMQ_URL`) | Durable, shared by all instances; for apps that already run RabbitMQ. No cancel by key |
| none | nothing | Jobs run from memory in this process, with retries; lost on a crash. Logs a warning in production. For tests and prototypes |

```ts
// src/app.ts
import { pgBoss } from '@temenosjs/pg-boss'

export const app = createApp().use(pgBoss({ url: env.DATABASE_URL })).use(loanModule)
```

Add the queue plugin **before** the modules that define jobs. pg-boss opens its own small
connection pool and creates its tables in its own schema (`pgboss`) when the app starts.

```ts
import { bullmq } from '@temenosjs/bullmq'

app.use(bullmq()) // REDIS_URL; or bullmq({ url, prefix, concurrency, process, timeout })
```

To run jobs in a separate worker, give the API `bullmq({ process: false })`: it adds jobs and runs
none. The worker is another app with the same jobs `.use()`d and `bullmq()` as usual; it runs every
job the API adds. Both need the same `prefix`.

BullMQ opens its own Redis connections (it needs blocking ones), so it does not share the `redis()`
cache plugin's. A job's `key` is its id: while a job with that key exists (waiting, delayed or
running), another `queue.add` with the same key is ignored, and `queue.cancel(key)` removes the one
waiting. A finished job is not kept, so the key can be used again. Job names may not contain `:`.

### SQS and RabbitMQ

```ts
import { sqs } from '@temenosjs/sqs'
import { rabbitmq } from '@temenosjs/rabbitmq'

app.use(sqs({ region: 'ap-south-1' })) // credentials from the usual AWS places (environment, role)
app.use(rabbitmq()) // RABBITMQ_URL; or rabbitmq({ url, prefix, concurrency })
```

Both are message brokers, so three things work differently from BullMQ and pg-boss:

- **`queue.cancel(key)` throws.** Neither broker can take a waiting message back by key. The error says so; use BullMQ or
  pg-boss if you need it, or make the job check its own state when it runs. A `key` is accepted and ignored.
- **`cron()` uses a timer and the database lock** (as with no queue), because neither broker has a scheduler. On SQLite
  there is no lock, so `tmn doctor` warns that every instance runs every occurrence.
- **Delay and retries are done by the plugin.** SQS delays up to 15 minutes by itself and sends a longer wait again
  each time it comes due; RabbitMQ holds a delayed message in a ladder of wait queues (1 s up to 24 h) and a router
  sends it on when due, accurate to about a second. A failed job is sent again after its backoff; once its attempts
  are used up it is rejected, so set a dead-letter queue on the broker (SQS `maxReceiveCount`, RabbitMQ
  dead-letter exchange) to keep it.

SQS creates one queue per job (`<prefix><job>`) when first used; `create: false` requires them to exist. A handler that
runs longer than `visibilityTimeout` (default 300 s) is run again, so keep jobs safe to repeat. RabbitMQ reconnects
by itself when the broker restarts, and `/ready` is `503` while it is down. Their tests run against ElasticMQ and a real
RabbitMQ: `docker compose up -d elasticmq rabbitmq`.

## Watch the queues

To see single jobs, retry them or cancel them in the browser, add the [job dashboard](./jobs-dashboard.md).

With `createApp({ ops: { metrics: true } })`, `/metrics` shows each job's queue, labelled with the job's
name (`queue="send-reminder"`):

| Metric | What | From |
|---|---|---|
| `temenos_jobs_waiting` | jobs due that no worker has taken yet | the queue |
| `temenos_jobs_delayed` | jobs waiting for a later time, and retries waiting their turn | the queue |
| `temenos_jobs_active` | jobs running now | the queue |
| `temenos_jobs_failed` | jobs that used up their attempts and are still kept | the queue |
| `temenos_jobs_lag_seconds` | age of the oldest job due and not taken (no queue plugin only) | the queue |
| `temenos_jobs_handled_total{outcome}` | runs on this instance, `ok` or `failed` (a failed run may be retried) | this instance |
| `temenos_job_duration_seconds` | how long runs on this instance took (histogram) | this instance |

The figures read from the queue are the same on every instance, so sum them with `max by (queue)`, not
`sum`. Each queue plugin tells what it can: BullMQ all four counts; pg-boss all four, refreshed by its
monitor (every `monitorIntervalSeconds`); SQS waiting, delayed and in flight (approximate, as SQS
counts); RabbitMQ only the messages ready in the job's queue (delayed jobs wait in shared delay queues).
A queue that does not answer within 2 s leaves its lines out of that scrape and logs a warning once.
The shipped alerts (`TemenosJobsPilingUp`, `TemenosJobsLate`, `TemenosJobsFailing`) and dashboard read
these; see [Health, readiness and metrics](./operations.md#dashboards-and-alerts).

## In tests

`testApp` replaces the queue with a recording one: jobs are recorded, never run, so a test decides
when work happens.

```ts
await t.events.flush() // when an on() listener adds the job, after the commit
expect(t.queue.scheduled(sendReminder)).toHaveLength(1)
// each entry: { job, payload, options: { at, delay, key } }
await t.queue.run(sendReminder) // runs the handler with each recorded payload
await t.queue.run(renderBatch, { attempt: 3 }) // as the last try: a throw runs onFailure
```

## Shutdown

On shutdown in-memory jobs stop waiting and running ones finish; pg-boss stops taking new jobs and
waits for running ones (up to 25 s).
