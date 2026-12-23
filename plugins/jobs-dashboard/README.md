# @temenosjs/jobs-dashboard

A page in your app that shows its background work: what waits, what runs, what failed and why. Try a job again, cancel one, run a cron now, or send a failed message once more, without touching the database.

![The job dashboard](https://temenosjs.github.io/temenos/guides/jobs-dashboard/overview-light.png)

## Install

```bash
bunx temenos add jobs-dashboard
```

This adds the package, writes `.use(jobsDashboard({ password: env.JOBS_DASHBOARD_PASSWORD }))` in `src/app.ts` and declares `JOBS_DASHBOARD_PASSWORD` in `src/config/env.ts`.

## Set it up

Choose a password of at least 16 characters and put it in `.env`, and in your host's settings for production:

```bash
JOBS_DASHBOARD_PASSWORD=...   # openssl rand -base64 24
```

## Usage

```ts
// src/app.ts
import { jobsDashboard } from '@temenosjs/jobs-dashboard'
import { pgBoss } from '@temenosjs/pg-boss'
import { createApp } from 'temenos'
import { env } from './config/env'
import { dailyFines, loanRoutes, sendReminder } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(pgBoss({ url: env.DATABASE_URL }))
  .use(jobsDashboard({ password: env.JOBS_DASHBOARD_PASSWORD })) // open /admin/jobs
  .use(sendReminder)
  .use(dailyFines)
  .use(loanRoutes)
```

Open `http://localhost:3000/admin/jobs`. The browser asks for a user name, where anything will do, and the password.

### Use your app's login in place of a password

If people sign in to your app with a cookie, as with [`@temenosjs/better-auth`](https://temenosjs.github.io/temenos/reference/plugins/better-auth), let the admins in:

```ts
export const adminOnly = jobsDashboard({
  allow: ({ user }) => user?.role === 'admin',
})
```

`allow` also hears whether someone wants to look or to change something:

```ts
// members of the support team may look, only admins may change anything
const supportTeam = ['u-7', 'u-9']

export const supportMayLook = jobsDashboard({
  allow: ({ user, action }) =>
    user?.role === 'admin' || (action === 'view' && supportTeam.includes(user?.id ?? '')),
})
```

The page shows the work of **every customer and user**. Let in your own team, never a customer's admin.

### When a job has failed

1. Open the job in the list of failed ones and read its error.
2. Fix the cause and deploy.
3. Press **Retry**. The job runs again with the same data.

### What it can show

| Queue | What you see |
|---|---|
| [`pg-boss`](https://temenosjs.github.io/temenos/reference/plugins/pg-boss), [`bullmq`](https://temenosjs.github.io/temenos/reference/plugins/bullmq), or none | Everything |
| [`sqs`](https://temenosjs.github.io/temenos/reference/plugins/sqs), [`rabbitmq`](https://temenosjs.github.io/temenos/reference/plugins/rabbitmq) | How many jobs wait, and the crons. These two cannot list their messages |

Failed messages come from the outbox table and, in a system of services, from this service's own dead letters.

Secrets in the data of a job are hidden as in the log, and the content of mails, texts and notifications is never shown.

## Options

| Option | Default | What it does |
|---|---|---|
| `password` | | A password for everyone who may open it, at least 16 characters |
| `allow` | | `({ request, user, action }) => boolean`, or a promise of one. `action` is `'view'` or `'change'` |
| `prefix` | `'/admin/jobs'` | Where the page is |
| `payloads` | `true` | `false` never sends the data of a job to the browser |

Give `password` or `allow`, exactly one. Without either the app does not start, so the page is never open by accident. The plugin reads no environment variables of its own; `JOBS_DASHBOARD_PASSWORD` belongs to your app.

## When it fails

| What you see | Why | Fix |
|---|---|---|
| `say who may open it with exactly one of allow or password` | Neither was given, or the variable is empty | Set `JOBS_DASHBOARD_PASSWORD` |
| `401` although you are logged in | Your app reads a token from a header, which the browser does not send when it opens a page | Use `password` |
| `403` on the page | `allow` did not answer `true` for you | Check the role of your user |
| `403 CSRF_REJECTED` on a button | A proxy changes the host or removes a header | Let `Host` and `x-jobs-dashboard` through unchanged |
| A job is missing | It is not added in this app, or the worker uses another `prefix` or `schema` | Add the job to the app that has the page |

## Testing

`testApp()` works as usual. Set `JOBS_DASHBOARD_PASSWORD=only-for-the-tests` in `.env.test`, which `bun test` reads.

See the [job dashboard guide](https://temenosjs.github.io/temenos/guides/jobs-dashboard), also for building a page of your own.
