# @temenosjs/sendgrid

Sends Temenos `mail` through [Twilio SendGrid](https://sendgrid.com), using its HTTP API (no SDK).

```bash
tmn add sendgrid
```

```ts
import { sendgrid } from '@temenosjs/sendgrid'

export const app = createApp().use(sendgrid({ from: 'Library <library@example.com>' })).use(loanModule)
```

- Reads the API key from `SENDGRID_API_KEY`; the "Mail Send" permission is enough. Options: `from` (default sender, required), `replyTo`, `region: 'eu'` for an EU subuser.
- A refused mail throws `SendGridError` (`status`, `retryable`: true for 429, 5xx and a lost connection).
- SendGrid has no idempotency keys: a `mail.queue` retry after a lost answer can deliver twice.
- For SMS through Twilio use `@temenosjs/twilio`.

See the [email guide](https://temenosjs.github.io/temenos/guides/mail).
