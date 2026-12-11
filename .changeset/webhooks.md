---
'temenos': minor
---

New `verifyWebhook(provider, secret, { tolerance? })`, used as a route's `webhook` option, checks a
provider's signature on the raw body, the timestamp window and replays, and answers `401`
(`INVALID_SIGNATURE`, `WEBHOOK_EXPIRED`, `WEBHOOK_REPLAYED`) otherwise. Presets: `stripe`, `github`,
`razorpay`, and `standard` (Standard Webhooks, as used by Svix and Resend). The route needs no login
and no CSRF check, and a delivery whose handler failed can be retried.
