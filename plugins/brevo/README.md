# @temenosjs/brevo

Sends your app's email through [Brevo](https://www.brevo.com). Your code calls [`mail.send` or `mail.queue`](https://temenosjs.github.io/temenos/guides/mail); this plugin hands the mail to Brevo. There is no SDK to install.

## Install

```bash
bunx temenos add brevo
```

This adds the package, writes `.use(brevo({ from: env.MAIL_FROM }))` in `src/app.ts`, declares `MAIL_FROM` in `src/config/env.ts` and lists `BREVO_API_KEY` in `.env.example`. A new app can start with it: `bunx temenos new library --mail brevo`.

## Set it up

1. In Brevo (once called Sendinblue), add your domain and create the DNS records it shows, or verify one sender address.
2. Create an API key. The SMTP key on the page beside it does not work here.
3. Put both in `.env`, and in your host's settings for production:

   ```bash
   MAIL_FROM="Library <hello@library.example>"
   BREVO_API_KEY=xkeysib-...
   ```

## Usage

```ts
// src/app.ts
import { brevo } from '@temenosjs/brevo'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(brevo({ from: env.MAIL_FROM })) // BREVO_API_KEY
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
- `mail.send` sends now and throws when Brevo refuses. Use it when the person is waiting for the answer.
- A queued mail has an idempotency key, which Brevo remembers for 15 minutes, so a retry in that time never sends it twice.

For designed mails, write [templates](https://temenosjs.github.io/temenos/guides/mail) and see them in the browser with [`@temenosjs/react-email`](https://temenosjs.github.io/temenos/reference/plugins/react-email).

## Options

| Option | Default | What it does |
|---|---|---|
| `from` | required | The sender of a mail that names none, such as `Library <hello@library.example>` |
| `replyTo` | none | Where answers go, for a mail that names none |


## Environment variables

| Variable | What it is |
|---|---|
| `BREVO_API_KEY` | The API key |

The app does not start without it.

## When it fails

`mail.send` throws `BrevoError` with the `status`, Brevo's own `code`, and `retryable`, which is `true` for 429, 5xx and a lost connection. `mail.queue` tries again by itself, and the last failure is in the log.

| What you see | Why | Fix |
|---|---|---|
| Status 401 | The key is wrong, or is the SMTP key | Create an API key |
| `invalid_parameter` | The sender is not verified, or an address is not valid | Verify the sender; check `from` and `to` |
| `not_enough_credits` | The plan's mails are used up | Look at your plan in Brevo |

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
BREVO_API_KEY=test
```

See the [email guide](https://temenosjs.github.io/temenos/guides/mail) for templates, attachments and previews.
