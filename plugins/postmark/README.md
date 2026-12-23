# @temenosjs/postmark

Sends Temenos `mail` through [Postmark](https://postmarkapp.com), using its HTTP API (no SDK).

```bash
tmn add postmark
```

```ts
import { postmark } from '@temenosjs/postmark'

export const app = createApp().use(postmark({ from: 'Library <library@example.com>' })).use(loanModule)
```

- Reads the server token from `POSTMARK_SERVER_TOKEN` (`POSTMARK_API_TEST` checks mails without delivering them). Options: `from` (default sender, required), `replyTo`, `messageStream`.
- A refused mail throws `PostmarkError` (`status`, `code`, `retryable`: true for 429, 5xx and a lost connection).
- Postmark has no idempotency keys: a `mail.queue` retry after a lost answer can deliver twice.

See the [email guide](https://temenosjs.github.io/temenos/guides/mail).
