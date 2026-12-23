# @temenosjs/mailgun

Sends Temenos `mail` through [Mailgun](https://www.mailgun.com), using its HTTP API (no SDK).

```bash
tmn add mailgun
```

```ts
import { mailgun } from '@temenosjs/mailgun'

export const app = createApp().use(mailgun({ from: 'Library <library@example.com>' })).use(loanModule)
```

- Reads `MAILGUN_API_KEY` and the sending domain, `MAILGUN_DOMAIN`. Options: `from` (default sender, required), `replyTo`, `region: 'eu'` for a domain in the EU region.
- A refused mail throws `MailgunError` (`status`, `retryable`: true for 429, 5xx and a lost connection).
- Mailgun has no idempotency keys: a `mail.queue` retry after a lost answer can deliver twice.

See the [email guide](https://temenosjs.github.io/temenos/guides/mail).
