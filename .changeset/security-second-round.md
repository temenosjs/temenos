---
'temenos': patch
'@temenosjs/typesense': patch
---

Security fixes from the second round of the review (ADR-196).

- **Sagas: a request id that names a saga step is kept only from another service of the system.** From anyone else, and from a visitor through the gateway, it is replaced (or refused with `401`), so a caller from outside cannot have an event taken as a step's answer. `forwarder()` sends on the request id the app gave the request. Apps that use sagas should update.
- **`verifyWebhook('paypal')` refuses a delivery whose signed time is older than four days** (PayPal retries for three) and remembers a delivery for as long; `tolerance` changes both.
- **`search.remove()` passes on only ids a document can have, and `search.query()` checks the shape of filter values** when it runs; the Typesense plugin quotes ids.
- **`audit.list()` refuses a filter that is not text.**
- **`tmn client` writes the visitor's address into the `/api` route** of SvelteKit, Astro, Nuxt, SolidStart and TanStack Start (`proxy(request, { address })`; `address` may be a function). A trusted proxy's `X-Forwarded-For` (`TRUST_PROXY` on the site) is used before it.
