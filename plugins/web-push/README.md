# @temenosjs/web-push

Sends Temenos notifications to browsers (Chrome, Edge, Firefox, Safari) with the Web Push protocol. No account, no SDK:
messages are encrypted for each browser. It implements the `Push` contract, used by `notify()`.

## Install

```bash
bunx tmn add web-push
bunx @temenosjs/web-push   # prints a pair of keys for .env; make them once and keep them
```

```ts
import { webPush } from '@temenosjs/web-push'
import { createApp, notifications } from 'temenos'

export const app = createApp()
  .use(webPush({ subject: 'mailto:help@library.example' }))
  .use(notifications({ types: [LoanDue] }))
```

- Environment: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`.
- Options: `subject` (how a push service can reach you: `mailto:` or an `https:` page), `ttl` (seconds a message waits for a browser that is offline, default 7 days), `services` (more push service hosts to accept).
- Only the browsers' own push services are accepted as endpoints, because the address comes from the client.
- A message is at most 3993 bytes of JSON. The service worker reads `{ title, body, url, tag, data }`.
- Failures throw `WebPushError` (`status`; `retryable` is true for 429 and 5xx) and are retried by `notify()`'s job. A subscription that is gone is forgotten.

The service worker and the browser code are in the [notifications guide](https://temenosjs.github.io/temenos/guides/notifications#push-to-browsers).
