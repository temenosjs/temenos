# @temenosjs/sendgrid

Sends your app's email through [Twilio SendGrid](https://sendgrid.com). Your code calls [`mail.send` or `mail.queue`](https://temenosjs.github.io/temenos/guides/mail); this plugin hands the mail to Twilio SendGrid. There is no SDK to install. For text messages from the same company use [`@temenosjs/twilio`](https://temenosjs.github.io/temenos/reference/plugins/twilio).

## Install

```bash
bunx temenos add sendgrid
```

This adds the package, writes `.use(sendgrid({ from: env.MAIL_FROM }))` in `src/app.ts`, declares `MAIL_FROM` in `src/config/env.ts` and lists `SENDGRID_API_KEY` in `.env.example`. A new app can start with it: `bunx temenos new library --mail sendgrid`.

## Set it up

1. In SendGrid, open **Settings, Sender Authentication** and authenticate your domain with the DNS records it shows. To try it out, verifying one sender address is enough.
2. Open **Settings, API Keys** and create a key with **Restricted Access** and only **Mail Send** switched on.
3. Put both in `.env`, and in your host's settings for production. The sender must be on the domain, or be the address, you verified:

   ```bash
   MAIL_FROM="Library <hello@library.example>"
   SENDGRID_API_KEY=SG....
   ```

## Usage

```ts
// src/app.ts
import { sendgrid } from '@temenosjs/sendgrid'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(sendgrid({ from: env.MAIL_FROM })) // SENDGRID_API_KEY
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
- `mail.send` sends now and throws when Twilio SendGrid refuses. Use it when the person is waiting for the answer.
- SendGrid cannot recognise a repeat. When its answer is lost on the way, the next try can send the mail twice. That is rare, and usually better than no mail.

For designed mails, write [templates](https://temenosjs.github.io/temenos/guides/mail) and see them in the browser with [`@temenosjs/react-email`](https://temenosjs.github.io/temenos/reference/plugins/react-email).

## Options

| Option | Default | What it does |
|---|---|---|
| `from` | required | The sender of a mail that names none, such as `Library <hello@library.example>` |
| `replyTo` | none | Where answers go, for a mail that names none |
| `region` | `'global'` | `'eu'` sends through SendGrid's servers in the EU. It needs the key of an EU subuser |


## Environment variables

| Variable | What it is |
|---|---|
| `SENDGRID_API_KEY` | The API key, `SG....` |

The app does not start without it.

## When it fails

`mail.send` throws `SendGridError` with the `status`, and `retryable`, which is `true` for 429, 5xx and a lost connection. `mail.queue` tries again by itself, and the last failure is in the log.

| What you see | Why | Fix |
|---|---|---|
| Status 401 | The key is wrong or was deleted | Create a new one |
| Status 403 | The sender is not verified, or the key may not send | Verify the domain, and give the key Mail Send |
| Status 429 | Too many mails at once | Use `mail.queue`, which waits and tries again |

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
SENDGRID_API_KEY=test
```

See the [email guide](https://temenosjs.github.io/temenos/guides/mail) for templates, attachments and previews.
