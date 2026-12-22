---
"temenos": minor
"@temenosjs/stripe": minor
"@temenosjs/razorpay": minor
---

Subscriptions on Stripe and Razorpay, and both in one app (ADR-156).

- `definePlans()` declares plans in code, with a price per currency, a period and a trial; the plugin makes them at the provider on first use. `subscriptions.start/get/change/cancel/uncancel/manage` runs them on the provider's hosted pages, where the card is saved. The webhook emits `SubscriptionChanged` (the whole subscription, with `access`), `SubscriptionPaid` and `SubscriptionPaymentFailed`. Add the subscription events to the webhook in the provider's dashboard.
- An app can install `stripe()` and `razorpay()` together: each `payments.*` and `subscriptions.*` call names one with `provider`, `tmn add` gives the second its own webhook address, and payment events now carry `provider`.
- `@temenosjs/stripe` no longer emits `PaymentSucceeded` or `PaymentFailed` for a Stripe Checkout that starts a subscription.
