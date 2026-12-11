---
'temenos': minor
---

Every route now has a request budget: 300 per minute per client address by default, answered
`429 RATE_LIMITED` with `Retry-After` and `RateLimit-*` headers. Tune it with
`security: { rateLimit }`, per route with `rateLimit: { max, per, by? }` or `rateLimit: false`, and
tell Temenos about a load balancer with `security: { trustProxy }` — `X-Forwarded-For` is ignored
otherwise, so it cannot be used to dodge the limit.
