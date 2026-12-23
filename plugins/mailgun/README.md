# @temenosjs/mailgun

Sends your app's email through [Mailgun](https://www.mailgun.com). Your code calls [`mail.send` or `mail.queue`](https://temenosjs.github.io/temenos/guides/mail); this plugin hands the mail to Mailgun. There is no SDK to install.

## Install

```bash
bunx temenos add mailgun
```

This adds the package, writes `.use(mailgun({ from: env.MAIL_FROM }))` in `src/app.ts`, declares `MAIL_FROM` in `src/config/env.ts` and lists `MAILGUN_API_KEY` and `MAILGUN_DOMAIN` in `.env.example`. A new app can start with it: `bunx temenos new library --mail mailgun`.

## Set it up

1. In Mailgun, add a sending domain such as `mg.library.example` and create the DNS records it shows. Choose the region, US or EU, with care: it cannot be changed later.
2. Create a sending key for the domain, or an API key.
3. Put them in `.env`, and in your host's settings for production:

   ```bash
   MAIL_FROM="Library <hello@mg.library.example>"
   MAILGUN_API_KEY=...
   MAILGUN_DOMAIN=mg.library.example
   ```

## Usage

```ts
// src/app.ts
import { mailgun } from '@temenosjs/mailgun'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(mailgun({ from: env.MAIL_FROM })) // MAILGUN_API_KEY, MAILGUN_DOMAIN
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
- `mail.send` sends now and throws when Mailgun refuses. Use it when the person is waiting for the answer.
- Mailgun cannot recognise a repeat. When its answer is lost on the way, the next try can send the mail twice. That is rare, and usually better than no mail.

For designed mails, write [templates](https://temenosjs.github.io/temenos/guides/mail) and see them in the browser with [`@temenosjs/react-email`](https://temenosjs.github.io/temenos/reference/plugins/react-email).

## Options

| Option | Default | What it does |
|---|---|---|
| `from` | required | The sender of a mail that names none, such as `Library <hello@library.example>` |
| `replyTo` | none | Where answers go, for a mail that names none |
| `region` | `'us'` | `'eu'` for a domain you made in the EU region |


## Environment variables

| Variable | What it is |
|---|---|
| `MAILGUN_API_KEY` | The sending key or API key |
| `MAILGUN_DOMAIN` | The sending domain, such as `mg.library.example` |

The app does not start without them.

## When it fails

`mail.send` throws `MailgunError` with the `status`, and `retryable`, which is `true` for 429, 5xx and a lost connection. `mail.queue` tries again by itself, and the last failure is in the log.

| What you see | Why | Fix |
|---|---|---|
| Status 401 | The key is wrong, or belongs to another domain | Copy the key again |
| Status 404, the domain is not known | A wrong domain, or one from the EU region | Check `MAILGUN_DOMAIN`, and set `region: 'eu'` |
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
MAILGUN_API_KEY=test
MAILGUN_DOMAIN=test.example
```

See the [email guide](https://temenosjs.github.io/temenos/guides/mail) for templates, attachments and previews.
