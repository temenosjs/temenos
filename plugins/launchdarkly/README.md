# @temenosjs/launchdarkly

Answers Temenos `flags.enabled()` and `flags.value()` from [LaunchDarkly](https://launchdarkly.com), through the official server SDK. Changes are streamed to the app; a flag costs no request.

```bash
bun add @temenosjs/launchdarkly
```

```ts
import { launchdarkly } from '@temenosjs/launchdarkly'

export const app = createApp().use(launchdarkly()).use(fineModule)
```

- Environment: `LAUNCHDARKLY_SDK_KEY`. With none, flags are read from `FLAG_<NAME>` variables.
- Options: `sdkKey`, `region` (`'us'`, `'eu'`, `'federal'`), `relayUrl` (a Relay Proxy), `tenantKind` (default `'tenant'`), `sendEvents` (default `true`), `startTimeoutSeconds` (default 5).
- The user id, the tenant (as a second context) and the `attributes` you pass are sent to LaunchDarkly; nothing else is.
- When LaunchDarkly cannot be reached: the last rules received, else the flag's declared default.

See the [feature flags guide](https://temenosjs.github.io/temenos/guides/flags).
