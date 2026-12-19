# @temenosjs/redis

## 1.2.0

### Minor Changes

- beb88ce: Keeps WebSocket rooms' presence in Redis, so every instance sees who is online (`realtime.online(room)`); entries of a crashed instance expire within a minute.

### Patch Changes

- Updated dependencies [a7f70de]
- Updated dependencies [beb88ce]
- Updated dependencies [9af7b64]
  - temenos@1.8.0

## 1.1.0

### Minor Changes

- a7bd180: Realtime across instances and replay: `redis()` from `@temenosjs/redis` now carries `realtime.publish` messages to the streams of every instance (Redis pub/sub, reconnected on its own). A browser that reconnects gets the messages it missed through `Last-Event-ID` (the last 100 per channel, kept 5 minutes), also on another instance. `RealtimeProvider` gains an optional `recent(channel)`.

### Patch Changes

- Updated dependencies [0be737b]
- Updated dependencies [a7bd180]
- Updated dependencies [a7bd180]
- Updated dependencies [a7bd180]
  - temenos@1.4.0

## 1.0.0

### Major Changes

- Temenos 1.0. The public API is frozen (ADR-096): nothing breaks from 0.3.2, and a breaking change from here on needs a new major version. Moving from 0.3: `bun add temenos@latest` and each `@temenosjs/*` package you use (see Upgrading).

### Patch Changes

- Updated dependencies [0a2ec99]
  - temenos@1.0.0

## 1.0.0-rc.0

### Major Changes

- Release candidate for 1.0. The public API is frozen (ADR-096): no breaking changes from 0.3.2, and from 1.0 on a breaking change needs a new major version. Try it with `bun add temenos@next`.

### Patch Changes

- Updated dependencies
  - temenos@1.0.0-rc.0

## 0.1.4

### Patch Changes

- 98c24c3: npm now links to the docs site: `homepage` points at https://temenosjs.github.io/temenos/ (each plugin at its own page there), and every README links to the matching guide.
- Updated dependencies [956001a]
- Updated dependencies [e5081df]
- Updated dependencies [98c24c3]
  - temenos@0.3.2

## 0.1.3

### Patch Changes

- 3d1a933: The README on npm is the full one, and its links point to the docs site instead of paths that only work in the repository.
- Updated dependencies [83836a7]
- Updated dependencies [3d1a933]
  - temenos@0.3.1

## 0.1.2

### Patch Changes

- Updated dependencies [c7755b8]
- Updated dependencies [ec8055d]
- Updated dependencies [0aec38b]
  - temenos@0.3.0

## 0.1.1

### Patch Changes

- `redis({ optional: true })` with no `REDIS_URL` falls back to an in-memory cache with a warning, as it does when Redis is unreachable. Before, it threw when the app started, which left every request failing.
- 062b536: Faster request path, with no change in behaviour: requests without an `Idempotency-Key` and apps without an auth provider no longer build a promise per request; request logs redact and scrub less work per line; security headers are copied in one step; the logger and plugin registry are kept on the request context instead of a `WeakMap` entry per request. About 14% more requests per second on a GET and 18% on a validated POST over a socket. The Redis and memcached caches now clear each command's timeout timer as soon as the command answers.
- Updated dependencies [062b536]
- Updated dependencies [d134faa]
- Updated dependencies [f62823e]
  - temenos@0.2.0

## 0.1.0

### Minor Changes

- 781b511: First release of Temenos and its official plugins. Before 1.0 a minor release may change behaviour
  or the API; a patch release only fixes.

### Patch Changes

- Updated dependencies [781b511]
  - temenos@0.1.0
