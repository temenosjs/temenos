# @temenosjs/paystack

Take payments with Paystack for Temenos (cards, bank transfer, USSD, mobile money) on its hosted page, through its REST API (no SDK).

```bash
tmn add paystack     # or: bun add @temenosjs/paystack
```

```ts
import { paystack } from '@temenosjs/paystack'

export const app = createApp().use(paystack()).use(fineModule)
```

- `PAYSTACK_SECRET_KEY` and `PAYSTACK_WEBHOOK_SECRET` (the webhook signing secret, `whsec_...`). Options: `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract: `payments.checkout/get/refund`. Mounts `POST /payments/webhook` (signature verified), which emits `PaymentSucceeded` and `PaymentRefunded`. Paystack says nothing about failed or abandoned payments.
- `customerEmail` is required. No subscriptions.
- Tested against a stand-in server written from Paystack's documentation, not a real account.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#paystack) for the steps in the dashboard.
