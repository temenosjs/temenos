# @temenosjs/ses

Sends your app's email through [Amazon SES](https://aws.amazon.com/ses/). Your code calls [`mail.send` or `mail.queue`](https://temenosjs.github.io/temenos/guides/mail); this plugin hands the mail to Amazon SES. It uses AWS's own client.

## Install

```bash
bunx temenos add ses
```

This adds the package and AWS's SES client, writes `.use(ses({ from: env.MAIL_FROM }))` in `src/app.ts`, declares `MAIL_FROM` in `src/config/env.ts` and lists `AWS_REGION` in `.env.example`. A new app can start with it: `bunx temenos new library --mail ses`.

## Set it up

1. In the SES console, choose the region you will use and verify your domain there with the DNS records it shows. Each region is separate.
2. Ask for production access on the same console. Until AWS gives it, SES only sends to addresses you verified.
3. Let the app send. Give the role it runs as this policy. Outside AWS, make an IAM user with it and an access key:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{ "Effect": "Allow", "Action": "ses:SendEmail", "Resource": "*" }]
   }
   ```

4. Put the values in `.env`, and in your host's settings for production. On AWS the role takes the place of the two keys:

   ```bash
   MAIL_FROM="Library <hello@library.example>"
   AWS_REGION=ap-south-1
   AWS_ACCESS_KEY_ID=AKIA...
   AWS_SECRET_ACCESS_KEY=...
   ```

## Usage

```ts
// src/app.ts
import { ses } from '@temenosjs/ses'
import { createApp } from 'temenos'
import { env } from './config/env'
import { reminderMailRoutes } from './modules/loans/reminder-mails.routes'

export const app = createApp()
  .use(ses({ from: env.MAIL_FROM })) // AWS_REGION and the usual AWS credentials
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
- `mail.send` sends now and throws when Amazon SES refuses. Use it when the person is waiting for the answer.
- SES cannot recognise a repeat. When its answer is lost on the way, the next try can send the mail twice. That is rare, and usually better than no mail.

For designed mails, write [templates](https://temenosjs.github.io/temenos/guides/mail) and see them in the browser with [`@temenosjs/react-email`](https://temenosjs.github.io/temenos/reference/plugins/react-email).

## Options

| Option | Default | What it does |
|---|---|---|
| `from` | required | The sender of a mail that names none, such as `Library <hello@library.example>` |
| `replyTo` | none | Where answers go, for a mail that names none |
| `region` | `AWS_REGION` | The AWS region your domain is verified in |
| `configurationSet` | none | An SES configuration set, which can report bounces, complaints and deliveries |
| `endpoint` | Amazon's | Another address of the API, such as a VPC endpoint |


## Environment variables

The AWS client reads the usual ones: `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, or the role of the machine.

## When it fails

`mail.send` throws `SesError` with the `status`, AWS's name for the error as `code`, and `retryable`, which is `true` for throttling, 5xx and a lost connection. The AWS client has made up to 3 tries of its own by then. `mail.queue` tries again by itself, and the last failure is in the log.

| What you see | Why | Fix |
|---|---|---|
| `MessageRejected`, "Email address is not verified" | The sender is not verified in this region, or you have no production access yet | Check the region, and steps 1 and 2 |
| `AccessDeniedException` | The role or user may not send | Add the policy above |
| `TooManyRequestsException` | More mails a second than your account may send | Use `mail.queue`, and ask AWS for a higher limit |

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
AWS_REGION=ap-south-1
```

See the [email guide](https://temenosjs.github.io/temenos/guides/mail) for templates, attachments and previews.
