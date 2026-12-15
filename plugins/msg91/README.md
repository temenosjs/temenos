# @temenosjs/msg91

Sends Temenos `sms` through [MSG91](https://msg91.com)'s Flow API.

```bash
bun add @temenosjs/msg91
```

```ts
import { msg91 } from '@temenosjs/msg91'

export const app = createApp().use(msg91({ templates: { 'due-reminder': '64f0c0ffee...' } })).use(loanModule)
```

- Reads the key from `MSG91_AUTH_KEY`. `templates` maps your template names to MSG91 template ids.
- The text and sender id belong to the registered template; a message gives the template and its variables.
- A refused text throws `Msg91Error` (`status`, `retryable`).

See the [SMS guide](https://temenosjs.github.io/temenos/guides/sms).
