# @temenosjs/smtp

Sends your app's email through any SMTP server: your company's, Gmail, or a provider that has no plugin of its own here. Your code calls [`mail.send` or `mail.queue`](https://temenosjs.github.io/temenos/guides/mail); this plugin sends the mail with [nodemailer](https://nodemailer.com).

## Install

```bash
bunx temenos add smtp
```

This adds the package and nodemailer, writes `.use(smtp({ from: env.MAIL_FROM }))` in `src/app.ts`, declares `MAIL_FROM` in `src/config/env.ts` and lists `SMTP_URL` in `.env.example`.

## Set it up

Your provider's SMTP page gives a host, a port, a user and a password. Write them as one address in `.env`, and in your host's settings for production:

```bash
MAIL_FROM="Library <hello@library.example>"
SMTP_URL=smtp://user:password@smtp.example.com:587
```

- `smtp://` with port 587 starts plain and switches to TLS. `smtps://` with port 465 is TLS from the start.
- Write special characters in the user or password as in any URL: `@` is `%40`, `/` is `%2F`, `:` is `%3A`.
- Most providers only send from a domain or address you verified with them.
- For Gmail, turn on 2-Step Verification, create an app password and use `smtps://you%40gmail.com:app-password@smtp.gmail.com:465`.

To see mails on your machine without sending them, run a catch-all server such as [Mailpit](https://mailpit.axllent.org) and open `http://localhost:8025`:

```bash
docker run --rm -p 1025:1025 -p 8025:8025 axllent/mailpit
# .env.local: SMTP_URL=smtp://localhost:1025
```

## Usage

```ts
// src/app.ts
import { smtp } from '@temenosjs/smtp'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(smtp({ from: env.MAIL_FROM })) // SMTP_URL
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
- `mail.send` sends now and throws when the server refuses. Use it when the person is waiting for the answer.
- SMTP cannot recognise a repeat, so a retry after a lost answer can send a mail twice.

## Options

| Option | Default | What it does |
|---|---|---|
| `from` | required | The sender of a mail that names none, such as `Library <hello@library.example>` |
| `replyTo` | none | Where answers go, for a mail that names none |
| `pool` | `false` | Keeps connections open between mails. Turn it on when you send many |

## Environment variables

| Variable | What it is |
|---|---|
| `SMTP_URL` | The server, user and password as one address |

The app does not start without it.

## When it fails

`mail.send` throws `SmtpError`, with the server's `responseCode`, nodemailer's `code`, and `retryable`. It is `false` when the server said no for good (a 5xx answer or a refused login). `mail.queue` tries again by itself, and the last failure is in the log.

| What you see | Why | Fix |
|---|---|---|
| `EAUTH` | Wrong user or password | Check them, and the characters that need `%` codes |
| `ETIMEDOUT` or `ECONNECTION` | The host cannot be reached. Many clouds block port 25 | Use 587 or 465 |
| `responseCode` 550 or 554 | The server refuses the sender or the person | Verify your domain with the provider |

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
SMTP_URL=smtp://localhost:1025
```

See the [email guide](https://temenosjs.github.io/temenos/guides/mail) for templates, attachments and previews.
