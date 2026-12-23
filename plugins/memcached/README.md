# @temenosjs/memcached

Keeps the app's [`cache`](https://temenosjs.github.io/temenos/guides/cache) in [Memcached](https://memcached.org), shared by every instance. Rate limits and the check for repeated webhooks use it too, so they hold across instances. It uses the `memjs` client.

Choose it when you already run Memcached. If you are free to choose, [`@temenosjs/redis`](https://temenosjs.github.io/temenos/reference/plugins/redis) also carries realtime messages between instances.

## Install

```bash
bunx temenos add memcached
```

This adds the package and `memjs`, writes `.use(memcached())` in `src/app.ts` and lists `MEMCACHED_SERVERS` in `.env.example`.

## Set it up

1. Run Memcached. On your machine:

   ```bash
   docker run --rm -p 11211:11211 memcached:1.6
   ```

2. Put its address in `.env`, and in your host's settings for production. Separate several servers with commas; keys are spread over them:

   ```bash
   MEMCACHED_SERVERS=localhost:11211
   # with a login: user:password@cache1.example.com:11211,user:password@cache2.example.com:11211
   ```

## Usage

```ts
// src/app.ts
import { memcached } from '@temenosjs/memcached'
import { createApp } from 'temenos'
import { catalogRoutes } from './modules/books/catalog.routes'

export const app = createApp()
  .use(memcached({ prefix: 'library:' })) // MEMCACHED_SERVERS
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

- `cache.wrap` answers from Memcached, or runs the function and keeps what it gives.
- `cache.get`, `set`, `delete` and `increment` are there too. Values are stored as JSON, and `increment` is atomic.
- A `ttl` is exact to the millisecond. The window of a counter follows the server's clock, which ticks once a second, so it can end up to a second early.
- Memcached throws old values out when it is full. Never keep something there that you cannot make again.

## Options

| Option | Default | What it does |
|---|---|---|
| `servers` | `MEMCACHED_SERVERS` | The servers, as in the variable |
| `prefix` | none | Put before every key, so several apps can share a server |
| `timeout` | `1000` | How long a command may take, in ms |

## Environment variables

| Variable | What it is |
|---|---|
| `MEMCACHED_SERVERS` | `host:port`, comma separated, each with `user:password@` when the server asks for a login (SASL) |

## When it fails

Memcached going down never fails a request that reads or writes the cache: a read finds nothing, a write does nothing, `cache.wrap` runs the function, and the failure is logged. Rate limits let the request through. `cache.increment` throws, because a made-up count would be wrong. `/ready` answers `503` until the server is back.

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

The plugin still reads its variable when the app is made, so set `MEMCACHED_SERVERS=localhost:11211` in `.env.test`, which `bun test` reads. Nothing has to run there.

See the [cache guide](https://temenosjs.github.io/temenos/guides/cache).
