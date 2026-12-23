# @temenosjs/brevo

Sends Temenos `mail` through [Brevo](https://www.brevo.com), using its HTTP API (no SDK).

```bash
tmn add brevo
```

```ts
import { brevo } from '@temenosjs/brevo'

export const app = createApp().use(brevo({ from: 'Library <library@example.com>' })).use(loanModule)
```

- Reads the API key from `BREVO_API_KEY`. Options: `from` (default sender, required), `replyTo`.
- A queued mail carries its idempotency key, so a `mail.queue` retry within 15 minutes never sends it twice.
- A refused mail throws `BrevoError` (`status`, `code`, `retryable`: true for 429, 5xx and a lost connection).

See the [email guide](https://temenosjs.github.io/temenos/guides/mail).
