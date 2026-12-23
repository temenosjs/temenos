# @temenosjs/cloudflare-kv

Keeps the app's [`cache`](https://temenosjs.github.io/temenos/guides/cache) in a [Cloudflare Workers KV](https://developers.cloudflare.com/kv/) namespace, through Cloudflare's REST API. There is no SDK to install.

Know what KV is before you choose it:

- **It is slow to agree.** A write or delete can take a minute or more to show everywhere.
- **It allows one write per second for each key**, and the API has a limit on requests.
- **It has no counter**, so rate limits and the check for repeated webhooks stay in each instance.

That suits a small cache of things that rarely change. For anything busier use [`@temenosjs/redis`](https://temenosjs.github.io/temenos/reference/plugins/redis) or [`@temenosjs/memcached`](https://temenosjs.github.io/temenos/reference/plugins/memcached).

## Install

```bash
bunx temenos add cloudflare-kv
```

This adds the package, writes the plugin with two ids for you to fill in to `src/app.ts`, and lists `CLOUDFLARE_API_TOKEN` in `.env.example`.

## Set it up

1. Create a namespace. The command prints its id, which the dashboard shows too:

   ```bash
   bunx wrangler kv namespace create library-cache
   ```

2. Copy your account id from the Cloudflare dashboard.
3. Create an API token with the permission **Workers KV Storage: Edit** for this account, and put it in `.env`, and in your host's settings for production:

   ```bash
   CLOUDFLARE_API_TOKEN=...
   ```

## Usage

The two ids are not secret, so they can be in the code:

```ts
// src/app.ts
import { cloudflareKv } from '@temenosjs/cloudflare-kv'
import { createApp } from 'temenos'
import { catalogRoutes } from './modules/books/catalog.routes'

export const app = createApp()
  .use(
    cloudflareKv({
      accountId: '0123456789abcdef0123456789abcdef',
      namespaceId: 'fedcba9876543210fedcba9876543210',
    }), // CLOUDFLARE_API_TOKEN
  )
  .use(catalogRoutes)
```

Cache something that is slow to make, and drop it when it changes:

```ts
// src/modules/books/catalog.routes.ts
export const catalogRoutes = routes('/catalog')
  // read from the database at most once in 10 minutes, however many people ask
  .get('/', () => cache.wrap('catalog', () => bookService.list(), { ttl: '10m' }), {
    public: true,
  })
  .post(
    '/',
    async ({ body }) => {
      const book = await bookService.add(body.title)
      await cache.delete('catalog') // the next reader gets the new list
      return book
    },
    { body: t.Object({ title: t.String() }), role: 'admin' },
  )
```

`cache.wrap` answers from KV, or runs the function and keeps what it gives. After `cache.delete`, a reader far away can still see the old value for a minute. A `ttl` under 60 seconds works, although KV itself refuses one, because each value carries its own end.

`cache.increment` is not there: calling it throws.

## Options

| Option | Default | What it does |
|---|---|---|
| `accountId` | required | Your Cloudflare account's id |
| `namespaceId` | required | The namespace's id |
| `prefix` | none | Put before every key, so several apps can share a namespace |
| `apiBase` | Cloudflare's | Another address for the API, such as a stand-in in a test |
| `timeout` | `5000` | How long a call may take, in ms |

## Environment variables

| Variable | What it is |
|---|---|
| `CLOUDFLARE_API_TOKEN` | The token made above |

The app does not start without it.

## When it fails

KV going down never fails a request: a read finds nothing, a write does nothing, `cache.wrap` runs the function, and the failure is logged. `/ready` answers `503` until it is back.

| What you see in the log | Why | Fix |
|---|---|---|
| Status 401 or 403 | The token is wrong, or lacks the permission | Create it again with Workers KV Storage: Edit |
| Status 404 | A wrong account or namespace id | Compare them with the dashboard |
| Status 429 | Too many writes to one key, or too many calls | Cache for longer, or use Redis |

## Testing

`testApp()` gives every app a cache in memory, so tests need no server. Read it with `t.cache`:

```ts
it('keeps the list until a book is added', async () => {
  const t = testApp(app) // the cache is in memory: no server needed
  await t.client.catalog.get()
  expect(await t.cache.get('catalog')).toHaveLength(1)

  await t.as(admin).catalog.post({ title: 'Emma' })
  expect(await t.cache.get('catalog')).toBeUndefined()
  await t.stop()
})
```

The plugin still reads its variable when the app is made, so set `CLOUDFLARE_API_TOKEN=test` in `.env.test`, which `bun test` reads.

See the [cache guide](https://temenosjs.github.io/temenos/guides/cache).
