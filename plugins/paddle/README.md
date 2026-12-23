# @temenosjs/paddle

Take payments and run subscriptions with Paddle Billing for Temenos. Paddle is the merchant of record: it handles sales tax and VAT. Uses its REST API (no SDK).

```bash
tmn add paddle     # or: bun add @temenosjs/paddle
```

```ts
import { paddle } from '@temenosjs/paddle'

export const app = createApp().use(paddle({ taxCategory: 'saas' })).use(fineModule)
```

- `PADDLE_API_KEY` (a sandbox key uses the sandbox), `PADDLE_CLIENT_TOKEN` and `PADDLE_WEBHOOK_SECRET`. Options: `taxCategory` (default `standard`), `taxMode` (default `internal`), `checkoutPage`, `prefix` (default `/payments`), `apiBase`, `timeout`.
- Provides the `Payments` contract with `subscriptions.*`. Mounts `POST /payments/webhook` (signature verified) and `GET /payments/checkout`, the page Paddle's checkout opens on: set it as the default payment link in Paddle.
- Send the webhook `transaction.completed`, `transaction.canceled`, `transaction.payment_failed`, `adjustment.created`, `adjustment.updated` and every `subscription.*` event.
- Plans come from `definePlans()`; nothing has to exist in Paddle's catalog.
- Tested against a stand-in server written from Paddle's documentation, not a real account.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#paddle) for the steps in the dashboard and the [subscriptions guide](https://temenosjs.github.io/temenos/guides/subscriptions).
