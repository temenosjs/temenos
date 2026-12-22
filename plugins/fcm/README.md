# @temenosjs/fcm

Sends Temenos notifications to iOS and Android apps, and to browsers that use the Firebase web SDK, with Firebase Cloud
Messaging (HTTP v1, no SDK). It implements the `Push` contract, used by `notify()`.

## Install

```bash
bunx tmn add fcm
```

```ts
import { fcm } from '@temenosjs/fcm'
import { createApp, notifications } from 'temenos'

export const app = createApp()
  .use(fcm())
  .use(notifications({ types: [LoanDue] }))
```

- Environment: `FCM_CREDENTIALS`, the JSON of a service account key on one line. Without it the plugin uses the Google Cloud machine's own account; then pass `projectId`.
- Options: `projectId` (default: the one in the credentials), `ttl` (seconds a message waits for a device that is offline, default 7 days), `baseUrl`.
- The app gets `url`, `type` and `notificationId` in the message's `data`.
- Failures throw `FcmError` (`status`, `code`; `retryable` is true for 429 and 5xx) and are retried by `notify()`'s job. A token that is no longer registered is forgotten.

See the [notifications guide](https://temenosjs.github.io/temenos/guides/notifications#push-to-phones).
