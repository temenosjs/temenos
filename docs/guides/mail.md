# Email

`mail` sends email through whichever mail plugin the app has. Your code never names the provider.

## Templates

An email is a React component. `mailTemplate` gives it a name, the data it needs (checked when you
send) and its subject:

```ts include=snippets/mail/due-soon.tsx#template
```

Rendering needs `@react-email/render` and `react` (`bun add @react-email/render react`). `render`
can also return an HTML string, and `text: (props) => '...'` replaces the plain-text version, which
is otherwise made from the component. The provider only ever receives the rendered `html` and `text`.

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

```ts
import { resend } from '@temenos/resend'

app.use(resend({ from: 'Library <library@example.com>' })) // key in RESEND_API_KEY
```

Resend: `from` is the default sender (a domain you verified in Resend), `replyTo` is optional. A
400-level answer is a permanent failure; a 429 or 5xx is thrown too, so `mail.queue` retries it.

## Development

With no mail plugin and `NODE_ENV` other than `production`, `mail.send` prints the mail (recipient,
subject and the start of the text) to the log instead of failing, so you can build a flow before
choosing a provider. In production a missing provider is an error.

## In tests

`testApp` records mail in memory: `t.mail.sent` has every message, with its `template` name and
`props`. `mail.queue` puts a `mail-send` job on `t.queue`; `await t.queue.run('mail-send')` sends it.
