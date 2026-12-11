# Cache

`cache` keeps values you would rather not compute again, and counts things. It needs no plugin: with
none, each instance of your app keeps a bounded cache in its own memory. Add `@temenos/redis` and every
instance shares one.

```ts include=snippets/cache/cache.ts#wrap
```

- `cache.get(key)` returns the value, or `undefined`.
- `cache.set(key, value, { ttl })` stores a JSON value; `ttl` is in seconds. With no `ttl` the value
  stays until deleted (or, in memory, until it is the oldest and the cache is full).
- `cache.delete(key)`.
- `cache.wrap(key, compute, { ttl })` returns the stored value, or runs `compute`, stores what it
  returns and returns that. Two callers at the same moment may both compute; an `undefined` result is
  not stored.
- `cache.increment(key, { ttl })` adds one to a counter and returns the new count. It is atomic, and
  the first call sets the counter's lifetime (later calls do not extend it).

Values are JSON: a `Date` comes back as a string, and a `Map` as `{}`.

## When the cache fails

A cache that is down never fails a request. `get` answers `undefined`, `set` and `delete` do
nothing, `wrap` computes the value, and the failure is logged. `increment` is the exception: it
throws, because a made-up count would be wrong.

## Redis

```ts
import { redis } from '@temenos/redis'

app.use(redis({ optional: true })) // REDIS_URL, or redis({ url })
```

Options: `url` (default `REDIS_URL`), `optional`, `prefix` (to share one Redis between apps) and
`timeout` (ms a command may take, default 1000).

`optional: true` lets the app start when Redis cannot be reached: it logs a warning and uses an
in-memory cache until it restarts. Without it, the app does not start.

With a shared cache installed, two more things hold across instances without any change to your code:

- **Rate limits** ([rate limiting](rate-limiting.md)) count in the cache, so a client is limited once,
  not once per instance. If the cache fails the request is allowed.
- **Webhook replay protection** ([webhooks](webhooks.md)) remembers deliveries in it, so a replay sent
  to another instance is caught. If the cache fails the instance falls back to its own memory.

## Tests

`testApp()` gives every app an in-memory cache: read it with `t.cache`.
