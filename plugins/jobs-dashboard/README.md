# @temenosjs/jobs-dashboard

A page in your app that shows its background work. See, retry and cancel jobs, run crons, and send failed messages again, in the browser.

```bash
tmn add jobs-dashboard     # or: bun add @temenosjs/jobs-dashboard
```

```ts
import { jobsDashboard } from '@temenosjs/jobs-dashboard'

export const app = createApp()
  .use(pgBoss({ url: env.DATABASE_URL }))
  .use(jobsDashboard({ password: env.JOBS_DASHBOARD_PASSWORD })) // open /admin/jobs
  .use(loanModule)
```

![The job dashboard](https://temenosjs.github.io/temenos/guides/jobs-dashboard/overview-light.png)

- **Closed until you say who may open it**, with exactly one of these:
  - `password`: the browser asks for it (any user name). At least 16 characters.
  - `allow: ({ request, user, action }) => user?.role === 'admin'`: for apps whose operators log in with a cookie session. Only `true` lets a request in. `action` is `'view'` or `'change'`, so you can let someone look and nothing more.
- The page shows the work of **every tenant and user**: allow your own operators, never a customer's admin.
- Works with `@temenosjs/pg-boss`, `@temenosjs/bullmq` and jobs run from memory. SQS and RabbitMQ cannot list their messages, so there it shows counts and crons only.
- Failed messages come from the outbox table and from this service's own dead letters in the broker.
- Payloads are redacted like the logs, and the content of queued mail, SMS and notifications is never shown. `payloads: false` leaves payloads out.
- `prefix` moves the page (default `/admin/jobs`).

To build a page of your own, use `background` from `temenos`.

See the [job dashboard guide](https://temenosjs.github.io/temenos/guides/jobs-dashboard).
