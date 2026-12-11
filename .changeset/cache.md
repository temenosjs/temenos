---
'temenos': minor
---

`cache` now has `increment` and `wrap`, works with no plugin (a bounded memory cache per app) and never
fails a call because the cache failed. New `memoryCache()`. With a cache provider that can count, rate
limits and webhook replay protection are shared across instances.
