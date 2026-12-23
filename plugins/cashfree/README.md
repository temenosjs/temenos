# @temenosjs/cashfree

Take payments with Cashfree Payment Links for Temenos (UPI, cards, net banking, wallets) on its hosted page, through its REST API (no SDK).

```bash
tmn add cashfree     # or: bun add @temenosjs/cashfree
```

```ts
import { cashfree } from '@temenosjs/cashfree'

export const app = createApp().use(cashfree()).use(fineModule)
```

- `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET` (also signs the webhooks) and `CASHFREE_ENVIRONMENT` (`sandbox` or `live`, the default). Options: `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract: `payments.checkout/get/refund`. Mounts `POST /payments/webhook` (signature verified), which emits `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`.
- Send the webhook the payment link and refund events, version `2023-08-01` or later.
- `customerPhone` is required; `cancelUrl` is not used. No subscriptions.
- Tested against a stand-in server written from Cashfree's documentation, not a real account.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#cashfree) for the steps in the dashboard.
