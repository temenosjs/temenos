# @temenosjs/razorpay

Take payments and run subscriptions for Temenos on Razorpay: Payment Links for single payments, Subscriptions for plans, trials and renewals, on the provider's hosted page, through its REST API (no SDK).

```bash
tmn add razorpay     # or: bun add @temenosjs/razorpay
```

```ts
import { razorpay } from '@temenosjs/razorpay'

export const app = createApp().use(razorpay()).use(fineModule)
```

- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. Options: `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract: `payments.checkout/get/refund`. Mounts `POST /payments/webhook` (signature verified, a repeated event id refused) which emits `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`.
- `subscriptions.start/get/change/cancel/manage` on Razorpay Subscriptions (turn them on in the dashboard), with plans from `definePlans()` (made at Razorpay on first use). Emits `SubscriptionChanged`, `SubscriptionPaid` and `SubscriptionPaymentFailed`; send the endpoint every `subscription.*` event. They run for ten years, a cancellation cannot be taken back, cancelling during a trial ends it at once, and a customer who pays by UPI or e-mandate cannot change plan.
- For payments, send the endpoint `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled` and `refund.processed`. Each link needs its own `reference`; there is no cancel page.
- Tested against a stand-in server written from Razorpay's documentation, not a real account.

See the [payments](https://temenosjs.github.io/temenos/guides/payments) and [subscriptions](https://temenosjs.github.io/temenos/guides/subscriptions) guides.
