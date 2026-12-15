# @temenosjs/memcached

Keeps the Temenos `cache` in [Memcached](https://memcached.org), shared by every instance. Uses `memjs`.

```bash
bun add @temenosjs/memcached
```

```ts
import { memcached } from '@temenosjs/memcached'

export const app = createApp().use(memcached()).use(loanModule)
```

- Servers from `MEMCACHED_SERVERS` or `memcached({ servers })`: `[user:pass@]host:port`, comma separated (SASL with a user).
- Options: `servers`, `prefix`, `timeout` (ms, default 1000).
- `cache.increment` is atomic, so rate limits, idempotency keys and webhook replay protection hold across instances.
- A `ttl` on a value is exact to the millisecond; a counter window follows the server clock, which ticks once a second, so it can end up to a second early. A failing server is a cache miss, never an error (except `increment`).

See the [cache guide](https://temenosjs.github.io/temenos/guides/cache).
