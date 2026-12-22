# @temenosjs/stripe

Take payments and run subscriptions for Temenos on Stripe: Checkout for the card, Billing for plans, trials and renewals, through its REST API (no SDK).

```bash
tmn add stripe     # or: bun add @temenosjs/stripe
```

```ts
import { stripe } from '@temenosjs/stripe'

export const app = createApp().use(stripe()).use(fineModule)
```

- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Options: `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract: `payments.checkout/get/refund`. Mounts `POST /payments/webhook` (signature verified, each Stripe event emitted once) which emits `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`.
- `subscriptions.start/get/change/cancel/uncancel/manage` on Stripe Billing, with plans from `definePlans()` (made at Stripe on first use). Emits `SubscriptionChanged`, `SubscriptionPaid` and `SubscriptionPaymentFailed`. `manage()` needs the customer portal turned on in the dashboard.
- Send the endpoint `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired` and `refund.created`; for subscriptions also `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.paid` and `invoice.payment_failed`.
- Tested against a stand-in server written from Stripe's documentation, not a real account.

See the [payments](https://temenosjs.github.io/temenos/guides/payments) and [subscriptions](https://temenosjs.github.io/temenos/guides/subscriptions) guides.
