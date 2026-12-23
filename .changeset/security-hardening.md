---
'temenos': minor
'@temenosjs/razorpay': patch
---

Security hardening from a review of what an app in production is exposed to (ADR-195).

- **`apiProxy()` and `apiClient()` no longer pass on an `X-Forwarded-For` the visitor wrote.** The site tells the API the visitor's address only when it knows it: set `TRUST_PROXY=1` on the site's server (or `trustProxy`) when a CDN, a load balancer or the host's edge is in front of the site, or give the address the kit knows: `proxy(request, { address })`. `X-Real-IP` and `Forwarded` are dropped too.
- **Rate limits count an IPv6 address by its `/64`,** the block one connection is given, so a client cannot get a new budget from each of its own addresses. `currentRequest().ip` is unchanged.
- **`verifyWebhook('github' | 'razorpay')` remembers a delivery by its signature,** not by `X-GitHub-Delivery` or `X-Razorpay-Event-Id`, which the signature does not cover. The same signed body is refused for 24 hours whatever id comes with it.
- **`ops.heap` needs a token of at least 32 characters** (`openssl rand -hex 32`): the route is outside the rate limit and a snapshot holds every secret in memory.
