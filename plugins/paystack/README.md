# @temenosjs/paystack

Take payments in Nigeria, Ghana, Kenya, South Africa and more with Paystack: cards, bank transfer, USSD and mobile money, on
Paystack's own page.

## Install

```bash
tmn add paystack     # or: bun add @temenosjs/paystack
```

`tmn add` installs the package, writes `.use(paystack())` into `src/app.ts` and adds the variables below to `.env.example`. If the
app already has a payment provider, it writes `paystack({ prefix: '/payments/paystack' })`, so that each has its own webhook address.

## Set it up

1. In the Paystack dashboard, under **Developers > API configuration**, copy the secret key and generate a **webhook signing
   secret** (`whsec_...`). Paystack signs the way the plugin checks only once there is one.
2. In the same place set the webhook URL to `https://your-app/payments/webhook`.
3. Fill in `.env`:

```bash
PAYSTACK_SECRET_KEY=sk_test_...
PAYSTACK_WEBHOOK_SECRET=whsec_...
```

Paystack cannot call `localhost`. For local work open a tunnel, with `cloudflared` or `ngrok`, and use its address.

## Usage

```ts
// src/app.ts
import { paystack } from '@temenosjs/paystack'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(paystack()).use(finePaymentRoutes).use(fineListeners)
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
      currency: 'NGN',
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

- `customerEmail` is required.
- Paystack sends nothing when a payment fails or is abandoned. There is no `PaymentFailed`, and `payments.get()` keeps answering
  `pending`: treat a fine that is still unpaid after a day as abandoned.
- `description` shows in your dashboard, not to the customer.
- Payments only. For plans that renew, use Stripe, Razorpay or Paddle.

## Options

| Option | Does | Default |
|---|---|---|
| `prefix` | First part of the webhook's address, `POST {prefix}/webhook` | `/payments` |
| `apiBase` | Address of Paystack's API | `https://api.paystack.co` |
| `timeout` | How long one request to Paystack may take, in milliseconds | `30_000` |

## Environment variables

| Variable | Needed | What it is |
|---|---|---|
| `PAYSTACK_SECRET_KEY` | yes | Secret key, `sk_test_...` or `sk_live_...` |
| `PAYSTACK_WEBHOOK_SECRET` | yes | Webhook signing secret, `whsec_...` |

The app does not start when a needed one is missing.

## When it fails

A request Paystack refuses throws `PaystackError`, with Paystack's reason, `status`, `code` and `retryable` (`true` for a 429 or a 5xx).

| You see | Why | Do this |
|---|---|---|
| `Paystack needs the email address of the customer` | `customerEmail` is missing | Pass it to `payments.checkout()` |
| `401 INVALID_SIGNATURE` on the webhook | No signing secret was generated, or it is another one's | Generate it in the dashboard and copy it; test and live have their own |
| `PaystackError` with `status` 401 | Wrong secret key | Copy it again |
| `Transaction ... has not been paid` | A refund of an unpaid checkout | Refund after `PaymentSucceeded` |

## Testing

Tests need no account. Put placeholders in `.env.test`:

```bash
PAYSTACK_SECRET_KEY=sk_test_key
PAYSTACK_WEBHOOK_SECRET=whsec_dGVzdA==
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

  const paid = { paymentId: 'pay_1', reference: 'fine-7', amount: 25_000, currency: 'NGN' }
  await runWithContext(t, () => emit(PaymentSucceeded, { ...paid, provider: 'paystack' }))
  await t.events.flush()
  expect(fines.get(7)?.paid).toBe(true)
  await t.stop()
})
```

The plugin itself is tested against a stand-in server written from Paystack's documentation, not a real account. Try your own
keys in test mode before you go live.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#paystack).
