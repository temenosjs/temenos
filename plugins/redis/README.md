# @temenosjs/redis

Keeps the Temenos cache in Redis, shared by every instance of your app, and carries realtime
messages to every instance.

```bash
bun add @temenosjs/redis
```

```ts
import { redis } from '@temenosjs/redis'

export const app = createApp().use(redis({ optional: true })).use(loanModule)
```

- Options: `url` (default: the `REDIS_URL` variable), `optional`, `prefix`, `timeout` (ms, default 1000).
- Powers `cache.get/set/delete/wrap/increment` (values are JSON).
- With it installed, the app's rate limits and webhook replay protection count in Redis, so they hold
  across instances. Without it, each instance counts on its own.
- Carries `realtime.publish` messages to the streams of every instance (Redis pub/sub on a second
  connection, reconnected on its own), and keeps the last 100 messages of each channel for 5 minutes
  so a browser that reconnects with `Last-Event-ID` gets what it missed, on any instance.
- A Redis that fails never fails a request: the cache answers as a miss, a rate limit lets the request
  through, a webhook is checked against the instance's own memory, a realtime message reaches only this
  instance's browsers. The failure is logged.
- `optional: true`: an app that cannot reach Redis at start, or has no `REDIS_URL`, logs a warning and uses an in-memory cache.

Uses Bun's built-in Redis client; no dependency.

See the [cache guide](https://temenosjs.github.io/temenos/guides/cache) and the
[realtime guide](https://temenosjs.github.io/temenos/guides/realtime).
