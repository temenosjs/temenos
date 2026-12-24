# @temenosjs/mollie

Take payments with Mollie: iDEAL, Bancontact, SEPA, cards and more, on Mollie's own page.

## Install

```bash
tmn add mollie     # or: bun add @temenosjs/mollie
```

`tmn add` installs the package, writes `.use(mollie())` into `src/app.ts` and adds the variables below to `.env.example`. If the
app already has a payment provider, it writes `mollie({ prefix: '/payments/mollie' })`, so that each has its own webhook address.

## Set it up

1. In the Mollie dashboard, under **Developers > API keys**, copy your key. `test_...` is for testing.
2. Make up a secret: `openssl rand -hex 32`. It becomes part of the webhook's address, so that only Mollie can call it.
3. Fill in `.env`:

```bash
MOLLIE_API_KEY=test_...
MOLLIE_WEBHOOK_SECRET=...                 # the text from step 2
APP_URL=https://your-app.example.com      # the public address of this app
```

There is no webhook to add in the dashboard: each payment tells Mollie where to call.

Mollie cannot call `localhost`. For local work open a tunnel, with `cloudflared` or `ngrok`, and use its address.

## Usage

```ts
// src/app.ts
import { mollie } from '@temenosjs/mollie'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(mollie()).use(finePaymentRoutes).use(fineListeners)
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

- Mollie's call has no signature and names only a payment. The plugin asks Mollie what happened instead of believing the call.
- Keep the query string of `/payments/webhook` out of your proxy's logs: the secret is in it.
- When you change the secret, payments started before can no longer report back.
- Payments only. For plans that renew, use Stripe, Razorpay or Paddle.

## Options

| Option | Does | Default |
|---|---|---|
| `prefix` | First part of the webhook's address, `POST {prefix}/webhook` | `/payments` |
| `baseUrl` | Public address of this app, which Mollie calls | `APP_URL` |
| `apiBase` | Address of Mollie's API | `https://api.mollie.com` |
| `timeout` | How long one request to Mollie may take, in milliseconds | `30_000` |

## Environment variables

| Variable | Needed | What it is |
|---|---|---|
| `MOLLIE_API_KEY` | yes | API key, `test_...` or `live_...` |
| `MOLLIE_WEBHOOK_SECRET` | yes | A random text you make up, 16 characters or more |
| `APP_URL` | unless `baseUrl` is given | Public address of this app |

The app does not start when a needed one is missing.

## When it fails

A request Mollie refuses throws `MollieError`, with Mollie's reason, `status`, `code` and `retryable` (`true` for a 429 or a 5xx).

| You see | Why | Do this |
|---|---|---|
| `mollie(): set APP_URL to the public address` | Mollie has nowhere to call | Set `APP_URL`; use a tunnel's address for local work |
| `401 INVALID_SIGNATURE` on the webhook | The secret changed after the payment was started, or someone else is calling | Keep the secret; look the payment up with `payments.get(id)` |
| `MollieError` with `status` 422 | Mollie refuses a value, such as a `localhost` address | Read the message; `code` names the field |
| `Payment ... has not been paid` | A refund of an unpaid checkout | Refund after `PaymentSucceeded` |

## Testing

Tests need no account. Put placeholders in `.env.test`:

```bash
MOLLIE_API_KEY=test_key
MOLLIE_WEBHOOK_SECRET=test-secret-of-16-or-more
APP_URL=https://library.example.com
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
  await runWithContext(t, () => emit(PaymentSucceeded, { ...paid, provider: 'mollie' }))
  await t.events.flush()
  expect(fines.get(7)?.paid).toBe(true)
  await t.stop()
})
```

The plugin itself is tested against a stand-in server written from Mollie's documentation, not a real account. Try your own
keys in test mode before you go live.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#mollie).
