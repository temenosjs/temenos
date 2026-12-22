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
  supports it (Resend does) never sends the mail twice. It resolves when queued, not sent. The queued
  job holds the rendered mail, not the props, so personal data is not stored twice. With no queue
  plugin it is sent from memory in this process: see [Background jobs](jobs.md).

Without a template give `subject` and `html` or `text`. Both accept `from` and `replyTo`.

## Providers

`tmn add resend` (or `tmn add smtp`) adds the plugin, its `.use()` and its env variables in one step.
The options:

```ts
import { resend } from '@temenosjs/resend'

app.use(resend({ from: 'Library <library@example.com>' })) // key in RESEND_API_KEY
```

Resend: `from` is the default sender (a domain you verified in Resend), `replyTo` is optional. A
400-level answer is a permanent failure; a 429 or 5xx is thrown too, so `mail.queue` retries it.

**SMTP** (`@temenosjs/smtp`, `tmn add smtp`) sends through any mail server with nodemailer: Amazon SES, Mailgun,
Postmark, Gmail or your own.

```ts
import { smtp } from '@temenosjs/smtp'

app.use(smtp({ from: 'Library <library@example.com>' })) // SMTP_URL=smtp://user:pass@host:587
```

`SMTP_URL` is the connection (`smtps://` for TLS from the start; the password is a secret and never
logged). `pool: true` keeps connections open for a busy app. A refusal (5xx) or a rejected login throws
`SmtpError` with `retryable: false`; a 4xx answer or an unreachable server throws it with `retryable: true`,
and `mail.queue` retries. SMTP has no idempotency: an `idempotencyKey` becomes the `Message-ID`, which lets
a receiving server drop a duplicate, but a retry after a lost reply can still deliver twice.

## Preview

With `@temenosjs/react-email` added, `tmn dev` prints a second address:

```text
[react-email] mail preview: http://127.0.0.1:4410/
```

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
