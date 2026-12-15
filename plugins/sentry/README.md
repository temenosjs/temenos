# @temenosjs/sentry

Sends unexpected errors to Sentry: every 500, a failed job and a failed event listener, with the
request id (tag) and the user id.

```bash
bun add @temenosjs/sentry
```

```ts
import { sentry } from '@temenosjs/sentry'

export const app = createApp().use(sentry({ release: env.GIT_SHA })).use(loanModule) // SENTRY_DSN
```

- Options: `dsn` (default `SENTRY_DSN`), `environment`, `release` (default `SENTRY_RELEASE`), `sampleRate`.
- With no DSN nothing is sent. Add the plugin first.
- Client errors (4xx) are not reported. Tracing is not turned on.

See the [errors guide](https://temenosjs.github.io/temenos/guides/errors).
