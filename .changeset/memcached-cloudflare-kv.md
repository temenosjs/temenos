---
'temenos': patch
'@temenos/memcached': minor
'@temenos/cloudflare-kv': minor
---

New cache providers: `@temenos/memcached` (shared by every instance, atomic counters, so rate limits and webhook replay hold across instances) and `@temenos/cloudflare-kv` (Cloudflare Workers KV through its REST API; no atomic counter, so rate limits stay per instance). `tmn add memcached|cloudflare-kv`; `tmn doctor` knows which cache shares counters.
