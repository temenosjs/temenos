# @temenosjs/razorpay

Take payments for Temenos with Razorpay Payment Links, on the provider's hosted page, through its REST API (no SDK).

```bash
tmn add razorpay     # or: bun add @temenosjs/razorpay
```

```ts
import { razorpay } from '@temenosjs/razorpay'

export const app = createApp().use(razorpay()).use(fineModule)
```

- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. Options: `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract: `payments.checkout/get/refund`. Mounts `POST /payments/webhook` (signature verified, a repeated event id refused) which emits `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`.
- Send the endpoint `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled` and `refund.processed`. Each link needs its own `reference`; there is no cancel page.
- Tested against a stand-in server written from Razorpay's documentation, not a real account.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments).
