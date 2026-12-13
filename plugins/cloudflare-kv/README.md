# @temenos/cloudflare-kv

Keeps the Temenos `cache` in a [Cloudflare Workers KV](https://developers.cloudflare.com/kv/) namespace, through the REST API (no SDK).

```bash
bun add @temenos/cloudflare-kv
```

```ts
import { cloudflareKv } from '@temenos/cloudflare-kv'

export const app = createApp().use(cloudflareKv({ accountId: '…', namespaceId: '…' })).use(catalogModule)
```

- The token is read from `CLOUDFLARE_API_TOKEN` (Workers KV Storage read and write).
- Options: `accountId`, `namespaceId`, `prefix`, `timeout` (ms, default 5000).
- KV is eventually consistent and allows one write per second per key: use it for a low-traffic cache of values that change rarely.
- No atomic counter, so there is no `increment`: rate limits and webhook replay protection stay per instance. Use `@temenos/redis` or `@temenos/memcached` for those.

See the [cache guide](../../docs/guides/cache.md).
