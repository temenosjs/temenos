# @temenosjs/mollie

Take payments with Mollie for Temenos (iDEAL, Bancontact, SEPA, cards and more) on its hosted page, through its REST API (no SDK).

```bash
tmn add mollie     # or: bun add @temenosjs/mollie
```

```ts
import { mollie } from '@temenosjs/mollie'

export const app = createApp().use(mollie()).use(fineModule)
```

- `MOLLIE_API_KEY`, `MOLLIE_WEBHOOK_SECRET` (a long random text you make up) and `APP_URL` (the public address of the app). Options: `baseUrl`, `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract: `payments.checkout/get/refund`. Mounts `POST /payments/webhook`, which asks Mollie what happened and emits `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`.
- Nothing to set in Mollie's dashboard: each payment tells Mollie where to call.
- No subscriptions.
- Tested against a stand-in server written from Mollie's documentation, not a real account.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#mollie) for the steps in the dashboard.
