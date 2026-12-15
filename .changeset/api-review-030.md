---
"temenos": minor
"@temenosjs/azure-blob": minor
"@temenosjs/gcs": minor
"@temenosjs/rabbitmq": minor
"@temenosjs/sqs": minor
"@temenosjs/kysely": minor
"@temenosjs/prisma": minor
"@temenosjs/mongodb": minor
"@temenosjs/stripe": patch
"@temenosjs/razorpay": patch
---

The 1.0 API review (design/API-REVIEW.md, ADR-096).

Breaking:
- `@temenosjs/mongodb`: `database()` is now `mongoDatabase()`, so it is no longer confused with `database` from `temenos`. Change `import { database } from '@temenosjs/mongodb'` to `import { mongoDatabase } from '@temenosjs/mongodb'`.
- `WebhookGuard` has only `provider`. Its `check` and `release` were internal. A guard can only come from `verifyWebhook()`.
- Helpers that were exported only for tests are removed: `sasUrl` and `sharedKey` (azure-blob), `encodePath` and `signedUrl` (gcs), `retryDelayMs` and `TIERS` (rabbitmq), `retryDelayMs` and `queueName` (sqs), `kyselyClassifier`, `prismaClassifier` and `mongoClassifier`.

Added:
- `verifyWebhook(provider, () => secret)`: a secret read on the first delivery, for plugins that learn it when they start. Stripe and Razorpay use it instead of building a guard by hand.
- The types `Static`, `JobRetryOptions`, `MailAddressing`, `MailMessage`, `DatabaseOptions`, `HttpClient` and `CircuitState` from `temenos`, and `Prompter` from `temenos/cli`. `http.create()` now returns `HttpClient` instead of `any`.
- `cache.set`, `cache.wrap` and `cache.increment` take `ttl` as a `Duration` (`'10m'`), as do `storage.signedUrl` and `storage.presignUpload` for `expiresIn`, and `realtime.stream` for `heartbeat`. Numbers still mean seconds.
- The `Flags` and `Realtime` provider contracts are marked experimental until a provider package ships.
