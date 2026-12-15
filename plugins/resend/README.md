# @temenosjs/resend

Sends Temenos `mail` through [Resend](https://resend.com), using its HTTP API (no SDK).

```bash
bun add @temenosjs/resend
```

```ts
import { resend } from '@temenosjs/resend'

export const app = createApp().use(resend({ from: 'Library <library@example.com>' })).use(loanModule)
```

- Reads the API key from `RESEND_API_KEY`. Options: `from` (default sender, required), `replyTo`.
- A mail's `idempotencyKey` is sent as `Idempotency-Key`, so `mail.queue` retries never duplicate it.
- A refused mail throws `ResendError` (`status`, `retryable`: true for 429 and 5xx).

See the [email guide](https://temenosjs.github.io/temenos/guides/mail).
