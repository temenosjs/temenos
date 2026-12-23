# @temenosjs/ses

Sends Temenos `mail` through [Amazon SES](https://aws.amazon.com/ses/), using the AWS SDK.

```bash
tmn add ses
```

```ts
import { ses } from '@temenosjs/ses'

export const app = createApp().use(ses({ from: 'Library <library@example.com>' })).use(loanModule)
```

- The region (`region` or `AWS_REGION`) and credentials come from the usual AWS places. The role needs `ses:SendEmail`.
- Options: `from` (default sender, required), `replyTo`, `region`, `configurationSet`, `endpoint`.
- A refused mail throws `SesError` (`status`, `code`, `retryable`: true for throttling, 5xx and a lost connection).
- SES has no idempotency keys: a retry after a lost answer can deliver twice.

See the [email guide](https://temenosjs.github.io/temenos/guides/mail).
