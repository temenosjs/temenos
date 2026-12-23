# @temenosjs/razorpay

## 1.2.0

### Minor Changes

- 11c46f8: Five more payment providers (ADR-170): `@temenosjs/paypal`, `@temenosjs/paddle` (payments and subscriptions, with sales tax and VAT handled by Paddle), `@temenosjs/mollie`, `@temenosjs/cashfree` and `@temenosjs/paystack`. Add one with `tmn add paypal`; the code that takes payments stays the same. `verifyWebhook` knows `'paypal'`, `'paddle'`, `'paystack'` and `'cashfree'`, and `payments.checkout()` takes a `customerPhone`, which Cashfree needs and Razorpay fills in.

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- 4ec68c5: Security hardening from a review of what an app in production is exposed to (ADR-195).
  
  - **`apiProxy()` and `apiClient()` no longer pass on an `X-Forwarded-For` the visitor wrote.** The site tells the API the visitor's address only when it knows it: set `TRUST_PROXY=1` on the site's server (or `trustProxy`) when a CDN, a load balancer or the host's edge is in front of the site, or give the address the kit knows: `proxy(request, { address })`. `X-Real-IP` and `Forwarded` are dropped too.
  - **Rate limits count an IPv6 address by its `/64`,** the block one connection is given, so a client cannot get a new budget from each of its own addresses. `currentRequest().ip` is unchanged.
  - **`verifyWebhook('github' | 'razorpay')` remembers a delivery by its signature,** not by `X-GitHub-Delivery` or `X-Razorpay-Event-Id`, which the signature does not cover. The same signed body is refused for 24 hours whatever id comes with it.
  - **`ops.heap` needs a token of at least 32 characters** (`openssl rand -hex 32`): the route is outside the rate limit and a snapshot holds every secret in memory.
- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0

## 1.1.0

### Minor Changes

- b8d9ba2: Subscriptions on Stripe and Razorpay, and both in one app (ADR-156).
  
  - `definePlans()` declares plans in code, with a price per currency, a period and a trial; the plugin makes them at the provider on first use. `subscriptions.start/get/change/cancel/uncancel/manage` runs them on the provider's hosted pages, where the card is saved. The webhook emits `SubscriptionChanged` (the whole subscription, with `access`), `SubscriptionPaid` and `SubscriptionPaymentFailed`. Add the subscription events to the webhook in the provider's dashboard.
  - An app can install `stripe()` and `razorpay()` together: each `payments.*` and `subscriptions.*` call names one with `provider`, `tmn add` gives the second its own webhook address, and payment events now carry `provider`.
  - `@temenosjs/stripe` no longer emits `PaymentSucceeded` or `PaymentFailed` for a Stripe Checkout that starts a subscription.

### Patch Changes

- Updated dependencies [2a0c6eb]
- Updated dependencies [3a557f5]
- Updated dependencies [dd3c652]
- Updated dependencies [c611d13]
- Updated dependencies [5fd9193]
- Updated dependencies [08d73dd]
- Updated dependencies [b8d9ba2]
- Updated dependencies [251ea14]
  - temenos@1.13.0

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

- c7755b8: The 1.0 API review (design/API-REVIEW.md, ADR-096).
  
  Breaking:
  - `@temenosjs/mongodb`: `database()` is now `mongoDatabase()`, so it is no longer confused with `database` from `temenos`. Change `import { database } from '@temenosjs/mongodb'` to `import { mongoDatabase } from '@temenosjs/mongodb'`.
  - `WebhookGuard` has only `provider`. Its `check` and `release` were internal. A guard can only come from `verifyWebhook()`.
  - Helpers that were exported only for tests are removed: `sasUrl` and `sharedKey` (azure-blob), `encodePath` and `signedUrl` (gcs), `retryDelayMs` and `TIERS` (rabbitmq), `retryDelayMs` and `queueName` (sqs), `kyselyClassifier`, `prismaClassifier` and `mongoClassifier`.
  
  Added:
  - `verifyWebhook(provider, () => secret)`: a secret read on the first delivery, for plugins that learn it when they start. Stripe and Razorpay use it instead of building a guard by hand.
  - The types `Static`, `JobRetryOptions`, `MailAddressing`, `MailMessage`, `DatabaseOptions`, `HttpClient` and `CircuitState` from `temenos`, and `Prompter` from `temenos/cli`. `http.create()` now returns `HttpClient` instead of `any`.
  - `cache.set`, `cache.wrap` and `cache.increment` take `ttl` as a `Duration` (`'10m'`), as do `storage.signedUrl` and `storage.presignUpload` for `expiresIn`, and `realtime.stream` for `heartbeat`. Numbers still mean seconds.
  - The `Flags` and `Realtime` provider contracts are marked experimental until a provider package ships.
- Updated dependencies [c7755b8]
- Updated dependencies [ec8055d]
- Updated dependencies [0aec38b]
  - temenos@0.3.0

## 0.1.1

### Patch Changes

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
