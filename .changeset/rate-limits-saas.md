---
"temenos": minor
"@temenosjs/better-auth": minor
"@temenosjs/redis": minor
"@temenosjs/memcached": minor
---

Rate limits for SaaS apps (ADR-151). `rateLimit` now counts `by: 'apiKey'` or `by: 'tenant'` (or a function returning a name, such as the email a login is for), takes `max` as a function for per-plan budgets, accepts a list of limits that all apply (checked in order; a refused request is not counted by the later ones), and offers `algorithm: 'sliding'` so a client cannot send twice the budget across a window edge. Sliding windows read the previous window with the new optional `Cache.count` (memory, `@temenosjs/redis` and `@temenosjs/memcached` have it; `cache.count(key)` is public). `@temenosjs/better-auth` now limits its sign-in, sign-up, password reset and code routes to 10 a minute per address and 5 per 10 minutes per account (`betterAuth(auth, { rateLimit })` to change, `false` to turn off). `trustProxy` defaults to the `TRUST_PROXY` environment variable; production logs a warning when `X-Forwarded-For` arrives while it is off, `tmn doctor` warns when deployment files do not set it, and `tmn gen infra --target k8s|helm` sets `TRUST_PROXY=1` on the service behind the ingress.
