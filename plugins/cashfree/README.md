# @temenosjs/cashfree

Take payments in India with Cashfree Payment Links: UPI, cards, net banking and wallets, on Cashfree's own page.

## Install

```bash
tmn add cashfree     # or: bun add @temenosjs/cashfree
```

`tmn add` installs the package, writes `.use(cashfree())` into `src/app.ts` and adds the variables below to `.env.example`. If the
app already has a payment provider, it writes `cashfree({ prefix: '/payments/cashfree' })`, so that each has its own webhook address.

## Set it up

1. In the Cashfree merchant dashboard, under **Developers > API Keys**, copy the client id and secret. Test and live each have
   their own.
2. Under **Developers > Webhooks**, add `https://your-app/payments/webhook` with the payment link and refund events, in version
   `2023-08-01` or later. There is no separate webhook secret: Cashfree signs with your client secret.
3. Fill in `.env`:

```bash
CASHFREE_CLIENT_ID=...
CASHFREE_CLIENT_SECRET=...
CASHFREE_ENVIRONMENT=sandbox
```

Cashfree cannot call `localhost`. For local work open a tunnel, with `cloudflared` or `ngrok`, and use its address.

## Usage

```ts
// src/app.ts
import { cashfree } from '@temenosjs/cashfree'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(cashfree()).use(finePaymentRoutes).use(fineListeners)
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
      currency: 'INR',
      reference: `fine-${params.id}`, // your own id; it comes back in the event
      description: 'Fine for a late book',
      customerPhone: body.phone,
      successUrl: 'https://library.example.com/fines/paid',
      cancelUrl: 'https://library.example.com/fines',
    })
    return { url } // send the member's browser here
  },
  {
    params: t.Object({ id: t.Numeric() }),
    body: t.Object({ phone: t.String() }),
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

- `customerPhone` is required, as `+919876543210`.
- There is no page to return to when the customer leaves, so `cancelUrl` is not used.
- Make refunds with `payments.refund()`. For a refund made in the dashboard Cashfree may not say which payment it belongs to,
  and then there is no `PaymentRefunded`.
- Payments only. For plans that renew, use Stripe, Razorpay or Paddle.

## Options

| Option | Does | Default |
|---|---|---|
| `prefix` | First part of the webhook's address, `POST {prefix}/webhook` | `/payments` |
| `apiBase` | Address of Cashfree's API | by `CASHFREE_ENVIRONMENT` |
| `timeout` | How long one request to Cashfree may take, in milliseconds | `30_000` |

## Environment variables

| Variable | Needed | What it is |
|---|---|---|
| `CASHFREE_CLIENT_ID` | yes | Client id |
| `CASHFREE_CLIENT_SECRET` | yes | Client secret; it also signs the webhook |
| `CASHFREE_ENVIRONMENT` | no | `sandbox` or `live` (the default) |

The app does not start when a needed one is missing.

## When it fails

A request Cashfree refuses throws `CashfreeError`, with Cashfree's reason, `status`, `code` and `retryable` (`true` for a 429 or a 5xx).

| You see | Why | Do this |
|---|---|---|
| `Cashfree needs the phone number of the customer` | `customerPhone` is missing | Pass it to `payments.checkout()` |
| `401 INVALID_SIGNATURE` on the webhook | Client secret of the other environment | Match it with `CASHFREE_ENVIRONMENT` |
| Paid, and no event | The payment link events are not selected | Add them under **Developers > Webhooks** |
| `Payment link ... has not been paid` | A refund of an unpaid link | Refund after `PaymentSucceeded` |

## Testing

Tests need no account. Put placeholders in `.env.test`:

```bash
CASHFREE_CLIENT_ID=test
CASHFREE_CLIENT_SECRET=test
CASHFREE_ENVIRONMENT=sandbox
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
    body: JSON.stringify({ phone: '+919876543210' }),
  })
  expect(await started.json()).toEqual({ url: 'https://pay.example.com/fine-7' })

  const paid = { paymentId: 'pay_1', reference: 'fine-7', amount: 25_000, currency: 'INR' }
  await runWithContext(t, () => emit(PaymentSucceeded, { ...paid, provider: 'cashfree' }))
  await t.events.flush()
  expect(fines.get(7)?.paid).toBe(true)
  await t.stop()
})
```

The plugin itself is tested against a stand-in server written from Cashfree's documentation, not a real account. Try your own
keys in test mode before you go live.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#cashfree).
