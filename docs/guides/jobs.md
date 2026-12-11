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

## Add and cancel

```ts include=snippets/jobs/jobs.ts#add
```

`queue.add(job, payload, { at, delay, key })` runs the job at a time (`at`), or after a wait
(`delay: '30s'`), or as soon as a worker is free. `key` names the job so `queue.cancel(key)`
removes it while it waits (a job that already started is not stopped).

`queue.add` is **not part of your database transaction**: a job added inside `transaction()` can
run before the transaction commits. To start work after a commit, `emit()` an event and call
`queue.add` from its listener, as above: the event is stored with your data and delivered after
the commit, and the listener is retried if adding fails.

## Retries

When a handler throws, the job is tried again. The default is 3 tries, waiting 10 s and then 20 s.
Change it per job:

```ts
job('send-reminder', handler, { retry: { attempts: 5, backoff: 'exponential', delay: '1m' } })
```

`attempts` counts every try, the first included. `backoff: 'fixed'` waits `delay` each time;
`'exponential'` doubles it. After the last try the job is failed and stays in the queue's tables
for inspection. Delivery is **at least once**: a job can run again after a crash, so make the
handler safe to repeat.

## Scheduled work (cron)

```ts include=snippets/jobs/jobs.ts#cron
```

`cron(name, expression, handler, { timezone })` runs on a schedule, **once across all instances**.
The expression has 5 fields (minute, hour, day, month, weekday), or 6 with seconds first; the
time zone is an IANA name and defaults to UTC. A bad expression or time zone fails when the file
loads. Add it with `.use()`.

- **With a queue plugin** (`@temenos/pg-boss`) the queue schedules it: one run per occurrence,
  retried like a job (3 tries) if it throws.
- **Without one**, each instance keeps a timer and takes a Postgres advisory lock for the
  occurrence: one instance runs it, the others skip. The lock is kept a few seconds past the
  occurrence so a server whose clock is slightly behind does not run it again, so keep server
  clocks in sync. A run longer than the interval makes the next occurrence skip. It needs the
  database plugin; with none, every instance runs every occurrence (a warning is logged once).
  This path has no retry: a failure is logged and the next occurrence runs as usual.
- Handlers are safe-to-repeat code too: an occurrence can run twice if an instance crashes mid-run.

In tests `t.queue.cron` lists the schedules and `await t.queue.run('daily-fines')` runs one.

## Choose a queue

| Provider | What it needs | Notes |
|---|---|---|
| `@temenos/pg-boss` | your Postgres | Durable, shared by all instances, no Redis |
| `@temenos/bullmq` | Redis (`REDIS_URL`) | Durable, shared by all instances; for apps that already run Redis |
| none | nothing | Jobs run from memory in this process, with retries; lost on a crash. Logs a warning in production. For tests and prototypes |

```ts
// src/app.ts
import { pgBoss } from '@temenos/pg-boss'

export const app = createApp().use(pgBoss({ url: env.DATABASE_URL })).use(loanModule)
```

Add the queue plugin **before** the modules that define jobs. pg-boss opens its own small
connection pool and creates its tables in its own schema (`pgboss`) when the app starts.

```ts
import { bullmq } from '@temenos/bullmq'

app.use(bullmq()) // REDIS_URL; or bullmq({ url, prefix, concurrency })
```

BullMQ opens its own Redis connections (it needs blocking ones), so it does not share the `redis()`
cache plugin's. A job's `key` is its id: while a job with that key exists (waiting, delayed or
running), another `queue.add` with the same key is ignored, and `queue.cancel(key)` removes the one
waiting. A finished job is not kept, so the key can be used again. Job names may not contain `:`.

## In tests

`testApp` replaces the queue with a recording one: jobs are recorded, never run, so a test decides
when work happens.

```ts
expect(t.queue.scheduled(sendReminder)).toHaveLength(1)
await t.queue.run(sendReminder) // runs the handler with each recorded payload
```

## Shutdown

On shutdown in-memory jobs stop waiting and running ones finish; pg-boss stops taking new jobs and
waits for running ones (up to 25 s).
