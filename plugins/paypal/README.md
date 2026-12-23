# @temenosjs/paypal

Take payments with PayPal for Temenos: the customer pays on PayPal's page, through its REST API (no SDK).

```bash
tmn add paypal     # or: bun add @temenosjs/paypal
```

```ts
import { paypal } from '@temenosjs/paypal'

export const app = createApp().use(paypal()).use(fineModule)
```

- `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID` (the id PayPal shows for the webhook) and `PAYPAL_ENVIRONMENT` (`sandbox` or `live`, the default). Options: `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract: `payments.checkout/get/refund`. Mounts `POST /payments/webhook` (certificate signature verified), which collects an approved payment and emits `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`.
- Send the webhook `CHECKOUT.ORDER.APPROVED`, `CHECKOUT.PAYMENT-APPROVAL.REVERSED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DECLINED` and `PAYMENT.CAPTURE.REFUNDED`. Without the webhook nobody is charged.
- No subscriptions.
- Tested against a stand-in server written from PayPal's documentation, not a real account.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#paypal) for the steps in the dashboard.
