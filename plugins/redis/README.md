# @temenosjs/redis

Gives every instance of your app one shared memory, in Redis. It holds the [`cache`](https://temenosjs.github.io/temenos/guides/cache), counts rate limits, remembers webhook deliveries, and carries [realtime](https://temenosjs.github.io/temenos/guides/realtime) messages from one instance to the browsers of another. It uses Bun's own Redis client, so there is nothing else to install.

You need it as soon as the app runs more than one instance. Without it each instance counts and remembers on its own.

## Install

```bash
bunx temenos add redis
```

This adds the package, writes `.use(redis({ optional: true }))` in `src/app.ts` and lists `REDIS_URL` in `.env.example`.

## Set it up

1. Run Redis. On your machine:

   ```bash
   docker run --rm -p 6379:6379 redis:7
   ```

   For production, use your cloud's Redis or run your own.

2. Put its address in `.env`, and in your host's settings for production. `rediss://` is TLS:

   ```bash
   REDIS_URL=redis://localhost:6379
   # with a password: rediss://default:password@redis.example.com:6380
   ```

## Usage

```ts
// src/app.ts
import { redis } from '@temenosjs/redis'
import { createApp } from 'temenos'
import { catalogRoutes } from './modules/books/catalog.routes'

export const app = createApp()
  .use(redis({ optional: true })) // REDIS_URL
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

- `cache.wrap` answers from Redis, or runs the function and keeps what it gives.
- `cache.get`, `set`, `delete` and `increment` are there too. Values are stored as JSON.

These work without another line of code once Redis is there:

| What | With Redis |
|---|---|
| [Rate limits](https://temenosjs.github.io/temenos/guides/rate-limiting) | A client has one budget, whatever instance answers |
| [Webhooks you receive](https://temenosjs.github.io/temenos/guides/webhooks) | A delivery sent twice is refused by every instance |
| [Realtime](https://temenosjs.github.io/temenos/guides/realtime) | `realtime.publish` reaches the browsers of every instance. The last 100 messages of a channel are kept for 5 minutes, so a browser that reconnects gets what it missed |

## Options

| Option | Default | What it does |
|---|---|---|
| `url` | `REDIS_URL` | The address of Redis |
| `optional` | `false` | `true` starts the app without Redis when it is missing or not reachable: a warning is logged and the cache lives in memory until the next start |
| `prefix` | none | Put before every key, so several apps can share one Redis |
| `timeout` | `1000` | How long a command may take, in ms |

## Environment variables

| Variable | What it is |
|---|---|
| `REDIS_URL` | The address, with user and password. Needed unless `url` is given or `optional` is on |

## When it fails

Redis going down never fails a request. Each part has its own way on, and the failure is logged:

| Part | While Redis is down |
|---|---|
| `cache.get`, `cache.wrap` | As if nothing was cached |
| `cache.increment` | Throws, because a made-up count would be wrong |
| Rate limits | The request goes through |
| Webhooks | The instance checks its own memory |
| Realtime | Reaches the browsers of this instance only |

`/ready` answers `503` meanwhile, so a load balancer can prefer another instance. The plugin connects again by itself.

At the start it is different: without `optional: true`, an app that cannot reach Redis does not start. Leave `optional` on in development. In production, decide whether a start without shared limits is acceptable.

## Testing

`testApp()` gives every app a cache in memory. Read it with `t.cache`:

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

The plugin still connects when it has an address. With `optional: true`, leave the address empty in `.env.test`, which `bun test` reads, and no server is needed:

```bash
# .env.test
REDIS_URL=
```

Without `optional`, a Redis must run for your tests.

See the [cache guide](https://temenosjs.github.io/temenos/guides/cache). For background jobs on Redis, add [`@temenosjs/bullmq`](https://temenosjs.github.io/temenos/reference/plugins/bullmq): it can use the same server.
