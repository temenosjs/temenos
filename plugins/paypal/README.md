# @temenosjs/paypal

Take payments with PayPal. The customer pays on PayPal's page, and your app hears when the money is in.

## Install

```bash
tmn add paypal     # or: bun add @temenosjs/paypal
```

`tmn add` installs the package, writes `.use(paypal())` into `src/app.ts` and adds the variables below to `.env.example`. If the
app already has a payment provider, it writes `paypal({ prefix: '/payments/paypal' })`, so that each has its own webhook address.

## Set it up

1. In the [PayPal developer dashboard](https://developer.paypal.com/dashboard/), under **Apps & Credentials**, make an app.
   Copy its client id and secret. Sandbox and live each have their own.
2. In the app's settings add a webhook to `https://your-app/payments/webhook` with these events:
   `CHECKOUT.ORDER.APPROVED`, `CHECKOUT.PAYMENT-APPROVAL.REVERSED`, `PAYMENT.CAPTURE.COMPLETED`,
   `PAYMENT.CAPTURE.DECLINED` and `PAYMENT.CAPTURE.REFUNDED`.
3. Copy the id PayPal shows for that webhook.
4. Fill in `.env`:

```bash
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
PAYPAL_WEBHOOK_ID=...
PAYPAL_ENVIRONMENT=sandbox
```

PayPal cannot call `localhost`. For local work open a tunnel, with `cloudflared` or `ngrok`, and use its address.

## Usage

```ts
// src/app.ts
import { paypal } from '@temenosjs/paypal'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(paypal()).use(finePaymentRoutes).use(fineListeners)
```

```ts
// src/modules/fines/fines.payments.ts
import {
  ConflictException,
  NotFoundException,
  on,
  PaymentSucceeded,
  payments,
  routes,
  t,
} from 'temenos'
import { Email } from 'temenos/schemas'

// stands in for your fines table
export const fines = new Map([[7, { amount: 25_000, paid: false }]])

export const finePaymentRoutes = routes('/fines', { tag: 'Fines', public: true }).post(
  '/:id/pay',
  async ({ params, body }) => {
    const fine = fines.get(params.id)
    if (!fine) throw new NotFoundException('No such fine')
    if (fine.paid) throw new ConflictException('This fine is already paid')
    const { url } = await payments.checkout({
      amount: fine.amount, // in minor units: 25_000 is 250.00
      currency: 'EUR',
      reference: `fine-${params.id}`, // your own id; it comes back in the event
      description: 'Fine for a late book',
      customerEmail: body.email,
      successUrl: 'https://library.example.com/fines/paid',
      cancelUrl: 'https://library.example.com/fines',
    })
    return { url } // send the member's browser here
  },
  {
    params: t.Object({ id: t.Numeric() }),
    body: t.Object({ email: Email() }),
    response: t.Object({ url: t.String() }),
  },
)

// the webhook has said that the money is in; the plugin checked that it is true
export const fineListeners = on(PaymentSucceeded, async function markFinePaid({ reference }) {
  const fine = fines.get(Number(reference.replace('fine-', '')))
  if (fine) fine.paid = true // safe to run twice: events can arrive again
})
```

`payments.get(id)` says how a payment stands, and `payments.refund(id, { amount })` gives money back, all of it without
`amount`. The events are `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`.

Good to know:

- **The webhook collects the money.** On PayPal's page the customer only approves. If the webhook does not reach your app,
  nobody is charged.
- The customer is back on `successUrl` before that. Show "we are confirming your payment" there, not "paid".
- HUF, JPY and TWD take whole amounts only.
- Payments only. For plans that renew, use Stripe, Razorpay or Paddle.

## Options

| Option | Does | Default |
|---|---|---|
| `prefix` | First part of the webhook's address, `POST {prefix}/webhook` | `/payments` |
| `apiBase` | Address of PayPal's API | by `PAYPAL_ENVIRONMENT` |
| `timeout` | How long one request to PayPal may take, in milliseconds | `30_000` |

## Environment variables

| Variable | Needed | What it is |
|---|---|---|
| `PAYPAL_CLIENT_ID` | yes | Client id of your PayPal app |
| `PAYPAL_CLIENT_SECRET` | yes | Its secret |
| `PAYPAL_WEBHOOK_ID` | yes | Id of the webhook, used to check its signature |
| `PAYPAL_ENVIRONMENT` | no | `sandbox` or `live` (the default) |

The app does not start when a needed one is missing.

## When it fails

A request PayPal refuses throws `PayPalError`, with PayPal's reason, `status`, `code` and `retryable` (`true` for a 429 or a 5xx).

| You see | Why | Do this |
|---|---|---|
| The customer approved and was not charged | The webhook does not reach the app | Check its address, and that `CHECKOUT.ORDER.APPROVED` is selected |
| `401 INVALID_SIGNATURE` on the webhook | `PAYPAL_WEBHOOK_ID` is another webhook's | Copy the id again; sandbox and live have their own |
| `PayPalError` with `status` 401 | The keys are of the other environment | Match them with `PAYPAL_ENVIRONMENT` |
| `Order ... has not been paid` | A refund of an unpaid checkout | Refund after `PaymentSucceeded` |

## Testing

Tests need no account. Put placeholders in `.env.test`:

```bash
PAYPAL_CLIENT_ID=test
PAYPAL_CLIENT_SECRET=test
PAYPAL_WEBHOOK_ID=test
PAYPAL_ENVIRONMENT=sandbox
```

and give the app a stand-in for the provider:

```ts
// src/modules/fines/fines.payments.test.ts
import { expect, it } from 'bun:test'
import { emit, PaymentSucceeded, Payments, type PaymentsProvider, runWithContext } from 'temenos'
import { testApp } from 'temenos/testing'
import { app } from '../../app'
import { fines } from './fines.payments'

const fake: PaymentsProvider = {
  checkout: async ({ reference }) => ({ id: 'pay_1', url: `https://pay.example.com/${reference}` }),
  get: async () => null,
  refund: async () => {
    throw new Error('not used')
  },
}

it('a paid fine is marked paid', async () => {
  const t = testApp(app, { overrides: [[Payments, fake]] })
  const started = await t.request('/fines/7/pay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'asha@example.com' }),
  })
  expect(await started.json()).toEqual({ url: 'https://pay.example.com/fine-7' })

  const paid = { paymentId: 'pay_1', reference: 'fine-7', amount: 25_000, currency: 'EUR' }
  await runWithContext(t, () => emit(PaymentSucceeded, { ...paid, provider: 'paypal' }))
  await t.events.flush()
  expect(fines.get(7)?.paid).toBe(true)
  await t.stop()
})
```

The plugin itself is tested against a stand-in server written from PayPal's documentation, not a real account. Try your own
keys in test mode before you go live.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#paypal).
