# @temenosjs/resend

Sends your app's email through [Resend](https://resend.com). Your code calls [`mail.send` or `mail.queue`](https://temenosjs.github.io/temenos/guides/mail); this plugin hands the mail to Resend's HTTP API. There is no SDK to install.

## Install

```bash
bunx temenos add resend
```

This adds the package, writes `.use(resend({ from: env.MAIL_FROM }))` in `src/app.ts`, declares `MAIL_FROM` in `src/config/env.ts` and lists `RESEND_API_KEY` in `.env.example`.

## Set it up

1. In Resend, add your domain and create the DNS records it shows. Until the domain is verified, Resend only sends to your own address.
2. Create an API key. "Sending access" is enough.
3. Put both in `.env`, and in your host's settings for production. The sender must be on the domain you verified:

   ```bash
   MAIL_FROM="Library <hello@library.example>"
   RESEND_API_KEY=re_...
   ```

## Usage

```ts
// src/app.ts
import { resend } from '@temenosjs/resend'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(resend({ from: env.MAIL_FROM })) // RESEND_API_KEY
  .use(reminderMailRoutes)
```

A route that sends a mail:

```ts
// src/modules/loans/reminder-mails.routes.ts
import { mail, routes, t } from 'temenos'
import { Email } from 'temenos/schemas'

export const reminderMailRoutes = routes('/reminder-mails').post(
  '/',
  async ({ body }) => {
    await mail.queue({
      to: body.email,
      subject: `"${body.title}" is due on ${body.dueOn}`,
      text: `Please return "${body.title}" by ${body.dueOn}.`,
    })
    return { queued: true }
  },
  {
    body: t.Object({ email: Email(), title: t.String(), dueOn: t.String() }),
  },
)
```

- `mail.queue` sends in a background job and tries again when it fails, up to 5 tries. Use it for almost every mail.
- `mail.send` sends now and throws when Resend refuses. Use it when the person is waiting for the answer.
- Every mail has an idempotency key, which Resend knows how to use, so a retry never sends the mail twice.

For designed mails, write [templates](https://temenosjs.github.io/temenos/guides/mail) and see them in the browser with [`@temenosjs/react-email`](https://temenosjs.github.io/temenos/reference/plugins/react-email).

## Options

| Option | Default | What it does |
|---|---|---|
| `from` | required | The sender of a mail that names none, such as `Library <hello@library.example>` |
| `replyTo` | none | Where answers go, for a mail that names none |

## Environment variables

| Variable | What it is |
|---|---|
| `RESEND_API_KEY` | The API key, `re_...` |

The app does not start without it.

## When it fails

`mail.send` throws `ResendError` with the `status`; `retryable` is `true` for 429 and 5xx. `mail.queue` tries again by itself, and the last failure is in the log.

| Status | Why | Fix |
|---|---|---|
| 401 or 403 | A wrong key, or the domain is not verified | Check the key, and the domain's page in Resend |
| 422 | An address or field is not valid | Read the message; check `from` and `to` |
| 429 | Too many mails at once | Use `mail.queue`, which waits and tries again |

## Testing

`testApp()` collects mails and sends nothing:

```ts
it('mails the member a reminder', async () => {
  const t = testApp(mailApp) // nothing is sent, and no account is needed
  const body = { email: 'asha@example.com', title: 'Dune', dueOn: '5 January' }
  await t.as('asha')['reminder-mails'].post(body)
  await t.queue.run('mail-send') // mail.queue() sends in a job

  expect(t.mail.sent[0]).toMatchObject({
    to: 'asha@example.com',
    subject: '"Dune" is due on 5 January',
  })
  await t.stop()
})
```

The plugin still reads its variables when the app is made. Give it placeholders in `.env.test`, which `bun test` reads:

```bash
# .env.test
MAIL_FROM=test@library.example
RESEND_API_KEY=test
```

See the [email guide](https://temenosjs.github.io/temenos/guides/mail) for templates, attachments and previews.
