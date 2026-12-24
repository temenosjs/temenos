# @temenosjs/postmark

Sends your app's email through [Postmark](https://postmarkapp.com). Your code calls [`mail.send` or `mail.queue`](https://temenosjs.github.io/temenos/guides/mail); this plugin hands the mail to Postmark. There is no SDK to install.

## Install

```bash
bunx temenos add postmark
```

This adds the package, writes `.use(postmark({ from: env.MAIL_FROM }))` in `src/app.ts`, declares `MAIL_FROM` in `src/config/env.ts` and lists `POSTMARK_SERVER_TOKEN` in `.env.example`. A new app can start with it: `bunx temenos new library --mail postmark`.

## Set it up

1. In Postmark, create a server for the app, and verify your domain or one sender address under **Sender Signatures**.
2. Open the server's **API Tokens** tab and copy the token.
3. Put both in `.env`, and in your host's settings for production:

   ```bash
   MAIL_FROM="Library <hello@library.example>"
   POSTMARK_SERVER_TOKEN=...
   ```

For a staging server, set the token to `POSTMARK_API_TEST`. Postmark then checks each mail and delivers none.

## Usage

```ts
// src/app.ts
import { postmark } from '@temenosjs/postmark'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(postmark({ from: env.MAIL_FROM })) // POSTMARK_SERVER_TOKEN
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
- `mail.send` sends now and throws when Postmark refuses. Use it when the person is waiting for the answer.
- Postmark cannot recognise a repeat. When its answer is lost on the way, the next try can send the mail twice. That is rare, and usually better than no mail.

For designed mails, write [templates](https://temenosjs.github.io/temenos/guides/mail) and see them in the browser with [`@temenosjs/react-email`](https://temenosjs.github.io/temenos/reference/plugins/react-email).

## Options

| Option | Default | What it does |
|---|---|---|
| `from` | required | The sender of a mail that names none, such as `Library <hello@library.example>` |
| `replyTo` | none | Where answers go, for a mail that names none |
| `messageStream` | `outbound` | The message stream to send through. Postmark wants newsletters in a broadcast stream |


## Environment variables

| Variable | What it is |
|---|---|
| `POSTMARK_SERVER_TOKEN` | The server's API token |

The app does not start without it.

## When it fails

`mail.send` throws `PostmarkError` with the `status`, Postmark's own `code`, and `retryable`, which is `true` for 429, 5xx and a lost connection. `mail.queue` tries again by itself, and the last failure is in the log.

| What you see | Why | Fix |
|---|---|---|
| Status 401 | The token is wrong, or is an account token | Copy the token of the server |
| `code` 400 or 401 with status 422 | The sender is not verified | Verify the domain or the address |
| `code` 406 | The address bounced before, or marked a mail as spam, and Postmark no longer sends to it | Correct the address, or reactivate it in Postmark |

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
POSTMARK_SERVER_TOKEN=test
```

See the [email guide](https://temenosjs.github.io/temenos/guides/mail) for templates, attachments and previews.
