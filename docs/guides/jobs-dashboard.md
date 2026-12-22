# Job dashboard

`@temenosjs/jobs-dashboard` adds a page to your app that shows its background work: the jobs that
wait, run or failed, the crons with their next and last run, and the messages that failed for good.
From the page you can run a failed job again, cancel one that waits, run a cron now, and send a
failed message again.

![The overview: how many jobs failed, a chart of what finished and failed over the last day, the failures by what went wrong, and the next crons](/guides/jobs-dashboard/overview-light.png){.light-only .screenshot}
![The overview: how many jobs failed, a chart of what finished and failed over the last day, the failures by what went wrong, and the next crons](/guides/jobs-dashboard/overview-dark.png){.dark-only .screenshot}

## Add it

```bash
tmn add jobs-dashboard     # or: bun add @temenosjs/jobs-dashboard
```

`tmn add` puts it in `src/app.ts` behind a password from the environment:

```ts include=snippets/jobs/dashboard.ts#password
```

Start the app and open `http://localhost:3000/admin/jobs`. The browser asks for a user name and a
password: type any name, and the password from `.env` (`local-only-password` until you change it).

## Say who may open it

The page can read and change the work of your whole app, so it is closed until you say who may open
it, in development too. Give **exactly one** of `password` and `allow`; with neither, or both, the
app does not start.

### With your app's login

If your operators log in to this app in the browser with a cookie session (Better Auth, OAuth), let
their role decide:

```ts include=snippets/jobs/dashboard.ts#allow
```

`allow` is asked on every request with `{ request, user, action }`, and may be `async`. `user` is
`null` when nobody is logged in. Only `true` lets the request in: any other answer, or an error, does
not. `action` is `'view'` for opening the page and `'change'` for every button, so you can let some
people look and nothing more; they do not see the buttons:

```ts include=snippets/jobs/dashboard.ts#view-only
```

::: warning Allow your own operators, not a customer's admin
The page shows the jobs of **every tenant and every user**. In a multi-tenant app, `role: 'admin'`
often means the admin of one customer. Check for a role that only your own team has.
:::

### With a password

Use `password` when your users log in with a token (JWT, API keys), which a browser does not send
when it opens a page, or when the app has no login. It must have at least 16 characters:

```bash
openssl rand -base64 24     # then set it as JOBS_DASHBOARD_PASSWORD
```

The example password is refused when `NODE_ENV` is `production`. Serve the app over HTTPS, because
the browser sends the password with each request.

## What you can do

| Page | What it shows | What you can do |
|---|---|---|
| Overview | How many jobs finished and failed in each half hour of the last day, what is in the queue now, the failures by what went wrong, the next crons, and a line for every job | Run all jobs that failed for the same reason again |
| Crons | The schedule in words, the next run, and how the last run went | Run one now |
| Failed messages | Events whose listener gave up, from the [outbox](./events.md#delivery) and from the [broker](./microservices.md#events-between-services) | Send again, delete |
| Failed | Jobs that used up their tries, with the error | Retry, delete |
| Waiting | Jobs that are due and no worker has taken yet | Cancel |
| Delayed | Jobs for a later time, and failed ones waiting for their next try | Run now, cancel |
| Running | Jobs a worker is running | Look: a running job is never stopped |
| Finished | What the queue still keeps | Look |
| Board | Every state side by side | Retry, run now |

![The failed jobs with their key, error, time and tries; two are selected and a bar offers to retry or delete them](/guides/jobs-dashboard/failed-jobs.png){.screenshot}

- **Several at once:** tick the boxes and choose from the bar at the bottom.
- **Search** looks in the name, ID, key, tenant, error and payload of the jobs in a list. The queue
  has no index for this, so the page reads the first 1,000 jobs and says so when there are more.
  Choose a job under **Job** to narrow the list down.
- **Ctrl K** (or ⌘K) opens quick actions: any page, any job, a cron to run. `/` goes to the search.
- **Hide** and **Customize** choose the columns. Drag a heading to move it, or its edge to change the
  width. Your browser remembers this, and the light or dark theme.
- The page refreshes every 10 seconds, but not while you select, read a dialog or point at a button.
  The pause button at the bottom of the sidebar stops it.
- Deleting and cancelling ask first.

Choose a job to see what happened to it: when it was added, started and failed, its tries, the error
and the payload. The address of that page can be sent to a colleague.

![A failed job: when it was added, started and failed, its error, and the payload with the API key redacted](/guides/jobs-dashboard/failed-job.png){.screenshot}

### A job failed. What now?

1. Open **Failed** and choose the job to read the error.
2. Fix the cause: deploy the fix, or wait until the other service is back.
3. Choose **Retry**. The job runs again with the same payload.

Retry only what is safe to run twice: a job that failed halfway has done part of its work. The page
of a failed message says **Send again** instead: only the listeners that did not finish run.

Each change writes a log line with the job, its id and who made it (`userId`, when they are logged
in), such as `job run again by hand`.

## What it hides

Payloads are redacted like your [logs](./logging.md): names such as `password` and `token`, the
names in `createApp({ logger: { redact } })`, and fields marked `pii` or `secret` in an event. The
body of queued mail, the variables of queued SMS and the text of queued notifications are never
shown, because they carry reset links and codes. A payload can still hold personal data under a name nothing marks; `payloads: false`
leaves all payloads out.

## Which queues it works with

| Queue | Lists, retries and cancels | Finished jobs |
|---|---|---|
| `@temenosjs/pg-boss` | yes | kept for pg-boss's own retention time |
| `@temenosjs/bullmq` | yes | the last 20 runs of each cron |
| none (memory) | yes, the jobs of this instance; the last 100 failed ones | none |
| `@temenosjs/sqs`, `@temenosjs/rabbitmq` | no: counts and crons only | none |

The charts of the last 24 hours come from the queue as well:

- **pg-boss** counts the finished and failed jobs still in its table, so they are there at once. A
  failed job that you delete or run again leaves its old place.
- **BullMQ** keeps two small counts a minute for each job name in Redis, for a day. They start with the
  first worker on the version that added the charts; a worker on an older version is not counted.
- **Memory** counts for this instance, from its start.

SQS and RabbitMQ have no charts and cannot list the messages they hold; use their own console. Failed messages need the
[outbox table](./events.md) or a broker plugin. In a system of services each service shows its own
failed messages; `tmn dlq` lists those of all of them.

## Options

| Option | Default | |
|---|---|---|
| `allow` | | `({ request, user, action }) => boolean`, or a promise of one. |
| `password` | | A shared password of at least 16 characters. |
| `prefix` | `'/admin/jobs'` | Where the page is. |
| `payloads` | `true` | `false` never sends a payload to the browser. |

Its routes are left out of the API reference. The page loads nothing from other sites, cannot be put in
a frame, is never cached, and takes changes only from itself.

## Build your own page

The dashboard is built on `background` from `temenos`, which you can use for a page or a script of
your own:

```ts include=snippets/jobs/dashboard.ts#own
```

| Call | Does |
|---|---|
| `background.jobs()` | Every job and cron, with counts |
| `background.list({ state, job, limit, offset })` | Jobs that are `waiting`, `delayed`, `active`, `failed` or `done` |
| `background.history({ job, hours })` | How many finished and failed in each half hour of the last day (`{ at, done, failed }`), or `null` when the queue does not know |
| `background.get(job, id)` | One job, or `null` |
| `background.retry(job, id)` / `remove(job, id)` | Runs it again or now / cancels or deletes it. `false` when it is gone |
| `background.runCron(name)` | Runs a cron once, on top of its schedule |
| `background.messages({ limit })` | Failed messages, and how many there are |
| `background.retryMessage(message)` / `discardMessage(message)` | Sends it again / deletes it |

It redacts like the dashboard, covers every tenant, and **checks nothing**: put a `role` on every
route that calls it. In a script, call it inside `runWithContext(app, fn)`. `testApp` replaces the
queue with one that only records, so there `list` is empty, and `retry` and `remove` throw.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| The app does not start: `say who may open it with exactly one of allow or password` | Neither or both were given, or the variable is empty | Give one; set `JOBS_DASHBOARD_PASSWORD` |
| `401` although you are logged in | Your app reads a token from a header, which the browser does not send when it opens a page | Use `password` |
| `403` on the page | `allow` did not answer `true` for this user | Check the role on `user` |
| `403 CSRF_REJECTED` on a button | A proxy changes the host, or removes the `x-jobs-dashboard` header | Pass both on unchanged |
| A job is not listed | Its `.use()` is missing in this app, or the worker uses another `prefix` or `schema` | Add the job to the app that shows the page |
| Last run is **Not known** | The cron has not finished a run the queue still keeps | It fills in after the next run |

## Related

- [Background jobs](./jobs.md)
- [Events](./events.md)
- [Health, readiness and metrics](./operations.md)
