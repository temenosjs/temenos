# @temenosjs/stripe

Take payments for Temenos with Stripe Checkout, on the provider's hosted page, through its REST API (no SDK).

```bash
tmn add stripe     # or: bun add @temenosjs/stripe
```

```ts
import { stripe } from '@temenosjs/stripe'

export const app = createApp().use(stripe()).use(fineModule)
```

- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Options: `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract: `payments.checkout/get/refund`. Mounts `POST /payments/webhook` (signature verified, each Stripe event emitted once) which emits `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`.
- Send the endpoint `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired` and `refund.created`.
- Tested against a stand-in server written from Stripe's documentation, not a real account.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments).
