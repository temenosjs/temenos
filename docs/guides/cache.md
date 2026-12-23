# Cache

`cache` keeps values you would rather not compute again, and counts things. It needs no plugin: with
none, each instance of your app keeps a bounded cache in its own memory. Add `@temenosjs/redis` and every
instance shares one.

```ts include=snippets/cache/cache.ts#wrap
```

- `cache.get(key)` returns the value, or `undefined`.
- `cache.set(key, value, { ttl })` stores a JSON value; `ttl` is a number of seconds or a duration
  string such as `'10m'`. With no `ttl` the value
  stays until deleted (or, in memory, until it is the oldest and the cache is full).
- `cache.delete(key)`.
- `cache.wrap(key, compute, { ttl })` returns the stored value, or runs `compute`, stores what it
  returns and returns that. An `undefined` result is not stored.
- `cache.increment(key, { ttl })` adds one to a counter and returns the new count. It is atomic, and
  the first call sets the counter's lifetime (later calls do not extend it).
- `cache.count(key)` reads a counter back without changing it: `0` when there is none. The memory
  cache, Redis and Memcached have it; sliding rate-limit windows use it.

Values are JSON: a `Date` comes back as a string, and a `Map` as `{}`.

A key is exactly what you write: the cache adds no user and no tenant to it. In an app with tenants, put
the tenant in the key of anything that differs per tenant (`` `plan:${currentTenant()}` ``), or one tenant
reads what was stored for another.

## When a busy key expires

A page a thousand people read has its value expire for all of them at once. Callers of `cache.wrap`
that miss the same key at the same moment, in one instance, wait for one `compute` and share its
result, or its error, so the database sees one query instead of a thousand. With four instances it
sees at most four.

- `cache.delete(key)` or `cache.set(key, ...)` while a value is being computed wins: later calls do
  not get the older value, and it is not stored.
- Inside `transaction()` each caller computes its own value. It holds a database connection, and
  waiting there for someone who needs one too could leave the pool empty.
- A `compute` that takes over 30 seconds, or whose request was cut off, is not waited for.

## When the cache fails

A cache that is down never fails a request. `get` answers `undefined`, `set` and `delete` do
nothing, `wrap` computes the value, and the failure is logged. `increment` and `count` are the
exceptions: they throw, because a made-up count would be wrong.

## Redis

`tmn add redis` writes this for you, with `REDIS_URL` in `.env.example`.

```ts
import { redis } from '@temenosjs/redis'

app.use(redis({ optional: true })) // REDIS_URL, or redis({ url })
```

Options: `url` (default `REDIS_URL`), `optional`, `prefix` (to share one Redis between apps) and
`timeout` (ms a command may take, default 1000).

`optional: true` lets the app start when Redis cannot be reached or `REDIS_URL` is not set: it logs a
warning and uses an in-memory cache until it restarts. Without it, the app does not start.

With a shared cache installed, two more things hold across instances without any change to your code:

- **Rate limits** ([rate limiting](rate-limiting.md)) count in the cache, so a client is limited once,
  not once per instance. If the cache fails the request is allowed.
- **Webhook replay protection** ([webhooks](webhooks.md)) remembers deliveries in it, so a replay sent
  to another instance is caught. If the cache fails the instance falls back to its own memory.

## Memcached

```ts
import { memcached } from '@temenosjs/memcached'

app.use(memcached()) // MEMCACHED_SERVERS, or memcached({ servers: 'cache1:11211,cache2:11211' })
```

Uses `memjs`. Servers are `[user:pass@]host:port`, comma separated (a user and password turn on SASL;
keys are spread over the servers by hash). Options: `servers`, `prefix`, `timeout` (ms, default 1000).
Counters are atomic, so rate limits, idempotency keys and webhook replay protection hold across
instances, as with Redis. A value's `ttl` is exact to the millisecond (the server's own expiry only
cleans up, in whole seconds). Memcached evicts when it is full, so a counter can be lost early: a rate
limit then lets a few extra requests through, never fewer. Memcached keys cannot hold spaces or exceed
250 bytes; the provider encodes them, and hashes long ones.

## Cloudflare KV

```ts
import { cloudflareKv } from '@temenosjs/cloudflare-kv'

app.use(cloudflareKv({ accountId: '…', namespaceId: '…' })) // CLOUDFLARE_API_TOKEN
```

For an app that runs outside Cloudflare but wants its cache in a KV namespace, through the REST API.
The token needs the Workers KV Storage read and write permissions. Know what KV is before you pick it:

- **Eventually consistent.** A write or delete can take a minute or more to show in other locations.
- **One write per second per key**, and the REST API shares Cloudflare's general API rate limit. It
  suits a low-traffic cache of values that change rarely, not a hot path.
- **No atomic counter**, so this provider has no `increment`: rate limits, idempotency keys and
  webhook replay protection stay per instance (the app warns once in production, and `tmn doctor`
  says so). Run `@temenosjs/redis` or `@temenosjs/memcached` next to it if you need them shared.
- KV refuses an expiry under 60 seconds; a shorter `ttl` still holds exactly, because the value
  carries its own expiry time.

Options: `accountId`, `namespaceId`, `prefix`, `timeout` (ms, default 5000).

## Tests

`testApp()` gives every app an in-memory cache: read it with `t.cache`.
