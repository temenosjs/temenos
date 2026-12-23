# Email

`mail` sends email through whichever mail plugin the app has. Your code never names the provider.

Telling a person that something happened? [`notify()`](/guides/notifications) emails them and also shows it in
your app, texts it or pushes it, following what each person chose. Use `mail` for everything else.

## Templates

An email is a React component. `mailTemplate` gives it a name, the data it needs (checked when you
send) and its subject:

```ts include=snippets/mail/due-soon.tsx#template
```

Set up React Email once with `tmn add react-email`. It adds `react-email` (the components and
`render`), `react` and `react-dom` to your app, turns on JSX in `tsconfig.json`, and adds the
development tool `@temenosjs/react-email` that gives you a [preview](#preview). Then build mails from
React Email's components:

```tsx
// src/modules/loans/loans.mail.tsx
import { Body, Button, Container, Heading, Html, Preview, Tailwind, Text } from 'react-email'
import { mailTemplate, t } from 'temenos'

export const DueSoon = mailTemplate('due-soon', {
  props: t.Object({
    member: t.String({ examples: ['Asha'] }),
    title: t.String({ examples: ['Dune'] }),
    dueOn: t.String({ examples: ['5 January'] }),
    renewUrl: t.String({ format: 'uri' }),
  }),
  subject: (p) => `"${p.title}" is due on ${p.dueOn}`,
  render: (p) => (
    <Html>
      <Preview>Please bring back {p.title}</Preview>
      <Tailwind>
        <Body className="bg-gray-100 font-sans">
          <Container className="mx-auto max-w-[480px] rounded-lg bg-white p-8">
            <Heading className="text-2xl">Your book is due soon</Heading>
            <Text>Hi {p.member}, please return <strong>{p.title}</strong> by {p.dueOn}.</Text>
            <Button href={p.renewUrl} className="rounded-md bg-emerald-700 px-5 py-3 text-white">
              Renew for 2 weeks
            </Button>
          </Container>
        </Body>
      </Tailwind>
    </Html>
  ),
})
```

`render` can also return an HTML string, and `text: (props) => '...'` replaces the plain-text
version, which is otherwise made from the component. The provider only ever receives the rendered
`html` and `text`. Without the tool, `bun add @react-email/render react` is all rendering needs.

## Send

```ts include=snippets/mail/mail.ts#send
```

- `mail.send(message)` sends now and resolves when the provider accepted it; it throws when it
  fails.
- `mail.queue(message)` renders now, then a background job sends it. A failure is retried up to 5
  times (30 s, 60 s, ...), and one idempotency key is used for every retry, so a provider that
  supports it (Resend and Brevo do) never sends the mail twice. It resolves when queued, not sent. The queued
  job holds the rendered mail, not the props, so personal data is not stored twice. With no queue
  plugin it is sent from memory in this process: see [Background jobs](jobs.md).

Without a template give `subject` and `html` or `text`. Both accept `from` and `replyTo`.

`to` is one address, or an array of addresses for several people. Each entry (and `from` and
`replyTo`) is exactly one address, with or without a name: `asha@example.com` or
`Asha <asha@example.com>`. A string that holds a list (`a@x.com, b@y.com`), a line break or
anything else a mail server could read as a second recipient is refused with an error before
anything is sent, and so is a subject with a line break. So an address typed into a form cannot
turn one mail into several; still validate it (`t.String({ format: 'email' })`).

## Providers

One command adds the plugin, its `.use()` and its env variables: `tmn add sendgrid`, or
`tmn new library-api --mail sendgrid` for a new app.

| Provider | Add it with | Env variables | A retry is never sent twice |
|---|---|---|---|
| [Resend](#resend) | `tmn add resend` | `RESEND_API_KEY` | yes |
| [Twilio SendGrid](#twilio-sendgrid) | `tmn add sendgrid` | `SENDGRID_API_KEY` | no |
| [Amazon SES](#amazon-ses) | `tmn add ses` | `AWS_REGION` and AWS credentials | no |
| [Postmark](#postmark) | `tmn add postmark` | `POSTMARK_SERVER_TOKEN` | no |
| [Mailgun](#mailgun) | `tmn add mailgun` | `MAILGUN_API_KEY`, `MAILGUN_DOMAIN` | no |
| [Brevo](#brevo) | `tmn add brevo` | `BREVO_API_KEY` | yes, for 15 minutes |
| [Any SMTP server](#smtp) | `tmn add smtp` | `SMTP_URL` | no |

Every one of them works the same way in your app:

- `from` is the default sender, required, as `library@example.com` or `Library <library@example.com>`.
  `tmn add` reads it from `MAIL_FROM`. `replyTo` is optional. A single mail can override both.
- The sender must be verified at the provider first: its domain (with the DNS records the provider
  shows you, SPF and DKIM) or, where the provider allows it, the single address.
- A refused mail throws the plugin's error (`SendGridError`, `SesError`, ...) with the provider's reason, its
  `status`, and `retryable`: `true` for a 429, a 5xx or a lost connection, `false` for a mistake such as an
  unverified sender. `mail.queue` tries again in every case, up to 5 tries in all.
- With several addresses in `to` it is one mail, and everyone in it sees the others. Send one mail each when
  they should not.

"No" in the last column means the provider has no idempotency keys. If its answer is lost on the way, the
retry can deliver the mail a second time. That is rare, and usually better than no mail.

**Changing provider:** `tmn remove resend`, then `tmn add sendgrid`. An app has one mail provider, and no
code that sends mail changes.

### Resend

```ts
import { resend } from '@temenosjs/resend'

app.use(resend({ from: 'Library <library@example.com>' })) // RESEND_API_KEY
```

### Twilio SendGrid

```ts
import { sendgrid } from '@temenosjs/sendgrid'

app.use(sendgrid({ from: 'Library <library@example.com>' })) // SENDGRID_API_KEY
```

1. In SendGrid, authenticate your domain (**Settings > Sender Authentication**), or verify one sender address
   to try it out.
2. Make an API key (**Settings > API Keys**) with **Restricted Access** and only **Mail Send** switched on. Put it
   in `SENDGRID_API_KEY`.

`region: 'eu'` sends through SendGrid's EU servers; it needs the key of an EU subuser. This is Twilio's
email service. For text messages use [`@temenosjs/twilio`](sms.md).

### Amazon SES

```ts
import { ses } from '@temenosjs/ses'

app.use(ses({ from: 'Library <library@example.com>', region: 'ap-south-1' }))
```

1. In the SES console, in the region you will use, verify your domain.
2. Ask AWS for production access. Until it is given, SES only sends to addresses you verified.
3. Allow the app to send: an IAM policy with `ses:SendEmail` on the role it runs as.

`region` is read from `AWS_REGION` when you leave it out. Credentials come from the usual AWS places: the role of
the task, pod or instance, or `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. `configurationSet` names
an SES configuration set, which publishes bounces, complaints and deliveries. The AWS client repeats a throttled or
failed call itself, up to 3 tries, before `mail.send` throws.

### Postmark

```ts
import { postmark } from '@temenosjs/postmark'

app.use(postmark({ from: 'Library <library@example.com>' })) // POSTMARK_SERVER_TOKEN
```

The token is on the **API Tokens** tab of your Postmark server. `messageStream` picks another stream than the
transactional one (`outbound`). In staging, set the token to `POSTMARK_API_TEST`: Postmark checks each mail and
delivers none. `PostmarkError` also has Postmark's own `code`, such as `406` for an address that bounced
before.

### Mailgun

```ts
import { mailgun } from '@temenosjs/mailgun'

app.use(mailgun({ from: 'Library <library@mg.example.com>' })) // MAILGUN_API_KEY, MAILGUN_DOMAIN
```

`MAILGUN_DOMAIN` is the sending domain you added in Mailgun, such as `mg.example.com`. A domain made in the EU
region needs `region: 'eu'`; without it Mailgun answers that it does not know the domain.

### Brevo

```ts
import { brevo } from '@temenosjs/brevo'

app.use(brevo({ from: 'Library <library@example.com>' })) // BREVO_API_KEY
```

Brevo was called Sendinblue. Use an API key, not the SMTP key beside it. Each queued mail carries
its idempotency key, which Brevo remembers for at least 15 minutes. All 5 tries of `mail.queue` start within
10 minutes, unless the queue itself stands still for longer.

### SMTP

`@temenosjs/smtp` sends through any mail server with nodemailer: Gmail, Zoho, your own, or a provider that has
no plugin here.

```ts
import { smtp } from '@temenosjs/smtp'

app.use(smtp({ from: 'Library <library@example.com>' })) // SMTP_URL=smtp://user:pass@host:587
```

`SMTP_URL` is the connection (`smtps://` for TLS from the start; the password is a secret and never
logged). `pool: true` keeps connections open for a busy app. A refusal (5xx) or a rejected login throws
`SmtpError` with `retryable: false`; a 4xx answer or an unreachable server throws it with `retryable: true`.
An idempotency key becomes the `Message-ID`, which lets a receiving server drop a duplicate.

### Another provider

A provider is one function. This is a whole plugin, and `mailContract` from
`temenos/testing/contracts` tests it (see [Plugins](plugins.md)):

```ts
import { definePlugin, Mail, t } from 'temenos'

export const acmeMail = definePlugin({
  name: 'acme-mail',
  temenos: '^1',
  provides: Mail,
  options: t.Object({ from: t.String() }),
  env: { ACME_MAIL_KEY: t.String({ secret: true }) },
  setup: ({ provide, options, env }) => {
    provide(Mail, {
      async send({ to, subject, html, text, from = options.from }) {
        const response = await fetch('https://api.acme.example/send', {
          method: 'POST',
          headers: { authorization: `Bearer ${env.ACME_MAIL_KEY}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from, to, subject, html, text }),
        })
        if (!response.ok) throw new Error(`Acme answered ${response.status}`) // mail.queue tries again
        return { id: ((await response.json()) as { id: string }).id }
      },
    })
  },
})
```

## Preview

With `@temenosjs/react-email` added, `tmn dev` prints a second address:

```text
[react-email] mail preview: http://127.0.0.1:4410/3fJx…/
```

The address holds a random token made at each start, as the env editor's does: without it every
path answers 404, so another user of the machine cannot read your templates.

The page lists every template exported from a `*.mail.tsx` (or `.ts`) file under `src/`, and shows
the one you pick as desktop, mobile, plain text or HTML source, with its subject. It renders exactly
as `mail.send` does. The props come from the schema: each property's first `examples` entry, else its
`default`, else a placeholder of its type, so add `examples` to see real-looking mail. You can edit the
props as JSON beside the preview (kept in your browser), and props that do not fit the schema show the
reason instead. Saving a file refreshes the page.

![The mail preview: the template list, the rendered mail and its props](/guides/mail/preview-light.png){.light-only .screenshot}
![The mail preview: the template list, the rendered mail and its props](/guides/mail/preview-dark.png){.dark-only .screenshot}

The same from the terminal, for a quick look or a script:

```bash
tmn mail                                         # every template and its file
tmn mail render due-soon                         # the HTML, with sample props
tmn mail render due-soon --text --props '{"member":"Asha","title":"Dune","dueOn":"5 January","renewUrl":"https://example.com"}'
```

The preview listens on `127.0.0.1` only (port 4410, `TMN_MAIL_PORT`, or
`tools: [['@temenosjs/react-email', { port: 4500 }]]` in `temenos.config.ts`), and a mail is shown in a
sandboxed frame that can run no script. Each render runs your template in a fresh process, so the page
always shows the code on disk. Templates somewhere else: `{ files: ['emails/**/*.tsx'] }`. The app never
imports the tool, so it is not in a production build.

## Development

With no mail plugin and `NODE_ENV` other than `production`, `mail.send` prints the mail (recipient,
subject and the start of the text) to the log instead of failing, so you can build a flow before
choosing a provider. In production a missing provider is an error.

## In tests

`testApp` records mail in memory: `t.mail.sent` has every message, with its `template` name and
`props`. `mail.queue` puts a `mail-send` job on `t.queue`; `await t.queue.run('mail-send')` sends it.

To test a template on its own, `renderMail` renders it as `mail.send` would, with no app:

```ts
import { renderMail } from 'temenos'

const { subject, html, text } = await renderMail(DueSoon, { member: 'Asha', title: 'Dune', dueOn: '5 January', renewUrl: 'https://example.com' })
expect(text).toContain('please return Dune')
```
