# @temenosjs/posthog

Answers Temenos `flags.enabled()` and `flags.value()` from [PostHog](https://posthog.com) feature flags, through the official SDK.

```bash
bun add @temenosjs/posthog
```

```ts
import { posthog } from '@temenosjs/posthog'

export const app = createApp().use(posthog()).use(fineModule)
```

- Environment: `POSTHOG_PROJECT_TOKEN`, `POSTHOG_SECRET_KEY` (optional: works flags out in the process, with no request per person), `POSTHOG_HOST` (default `https://us.i.posthog.com`).
- With no project token, flags are read from `FLAG_<NAME>` variables.
- Options: `projectToken`, `host`, `tenantGroup` (default `'tenant'`), `refreshSeconds` (default 30), `sendEvents` (default `true`), `startTimeoutSeconds` (default 5).
- The PostHog key is the flag's name with `.` written as `_`. Number and text flags read the payload or the variant.
- The user id, the tenant (as a group) and the `attributes` you pass are sent to PostHog; nothing else is.
- When PostHog cannot be reached: the last known answer, else the flag's declared default.

See the [feature flags guide](https://temenosjs.github.io/temenos/guides/flags).
