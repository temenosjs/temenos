# @temenosjs/smtp

Sends Temenos mail through any SMTP server (Amazon SES, Mailgun, Postmark, Gmail, your own) with
[nodemailer](https://nodemailer.com). It implements the `Mail` contract.

## Install

```bash
tmn add smtp
```

or by hand: `bun add @temenosjs/smtp nodemailer` and `bun add -d @types/nodemailer`.

```ts
import { smtp } from '@temenosjs/smtp'

export const app = createApp().use(smtp({ from: 'Library <library@example.com>' })).use(loanModule)
```

Set `SMTP_URL` (`smtp://user:pass@host:587`, or `smtps://` for TLS from the start). Options: `from`
(required), `replyTo`, `pool`. Failures throw `SmtpError` (`retryable` is false for a 5xx refusal or a
rejected login). See the [mail guide](https://temenosjs.github.io/temenos/guides/mail).
