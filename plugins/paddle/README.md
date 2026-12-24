# @temenosjs/paddle

Take payments and run subscriptions with Paddle Billing. Paddle is the seller towards your customer (the "merchant of
record"): it works out, collects and pays sales tax and VAT.

## Install

```bash
tmn add paddle     # or: bun add @temenosjs/paddle
```

`tmn add` installs the package, writes `.use(paddle())` into `src/app.ts` and adds the variables below to `.env.example`. If the
app already has a payment provider, it writes `paddle({ prefix: '/payments/paddle' })`, so that each has its own webhook address.

## Set it up

1. In Paddle, under **Developer tools > Authentication**, make an API key that may read and write transactions, customers,
   subscriptions, adjustments and customer portal sessions, and a client-side token.
2. Under **Checkout > Checkout settings**, set the default payment link to `https://your-app/payments/checkout`. The plugin
   serves that page. For live payments Paddle must approve the domain first (**Website approval**).
3. Under **Developer tools > Notifications**, add a destination `https://your-app/payments/webhook` with
   `transaction.completed`, `transaction.canceled`, `transaction.payment_failed`, `adjustment.created`,
   `adjustment.updated` and every `subscription.*` event. Copy its secret key.
4. Fill in `.env`:

```bash
PADDLE_API_KEY=pdl_sdbx_apikey_...   # a sandbox key uses the sandbox
PADDLE_CLIENT_TOKEN=test_...
PADDLE_WEBHOOK_SECRET=pdl_ntfset_...
```

Paddle cannot call `localhost`. For local work open a tunnel, with `cloudflared` or `ngrok`, and use its address.

## Usage

```ts
// src/app.ts
import { paddle } from '@temenosjs/paddle'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp().use(paddle()).use(finePaymentRoutes).use(fineListeners)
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

- Nothing has to be set up in Paddle's catalog: each payment and each plan brings its own price.
- Subscriptions work too: `definePlans()` and `subscriptions.start()`, see the [subscriptions guide](https://temenosjs.github.io/temenos/guides/subscriptions).
- Paddle reviews most live refunds. `payments.refund()` answers `pending`, and `PaymentRefunded` follows once it is approved.
- A checkout nobody finishes stays open, so `PaymentFailed` comes only when you cancel it in Paddle.

## Options

| Option | Does | Default |
|---|---|---|
| `prefix` | First part of the addresses, `POST {prefix}/webhook` and `GET {prefix}/checkout` | `/payments` |
| `taxCategory` | What you sell, by Paddle's list: `saas`, `ebooks`, `digital-goods`, ... All but `standard` must be allowed for your account | `standard` |
| `taxMode` | `internal`: your price includes tax. `external`: tax is added on top. `location`: as usual where the customer lives. `account_setting`: as set in Paddle | `internal` |
| `checkoutPage` | A page of your own that loads Paddle.js | the default payment link |
| `apiBase` | Address of Paddle's API | the sandbox for a sandbox key, else live |
| `timeout` | How long one request to Paddle may take, in milliseconds | `30_000` |

## Environment variables

| Variable | Needed | What it is |
|---|---|---|
| `PADDLE_API_KEY` | yes | API key |
| `PADDLE_CLIENT_TOKEN` | yes | Client-side token, used by the checkout page |
| `PADDLE_WEBHOOK_SECRET` | yes | Secret key of the notification destination |

The app does not start when a needed one is missing.

## When it fails

A request Paddle refuses throws `PaddleError`, with Paddle's reason, `status`, `code` and `retryable` (`true` for a 429 or a 5xx).

| You see | Why | Do this |
|---|---|---|
| `Paddle returned no checkout url` | No default payment link | Set it to `https://your-app/payments/checkout` |
| The checkout page shows an error | The client token is of the other environment, or the domain is not approved | Use a `test_` token with a sandbox key; ask for website approval |
| `401 INVALID_SIGNATURE` on the webhook | Another destination's secret | Copy the secret key again |
| `Paddle is still completing transaction ...` | A refund right after the payment | Try again in a minute |

## Testing

Tests need no account. Put placeholders in `.env.test`:

```bash
PADDLE_API_KEY=pdl_sdbx_apikey_test
PADDLE_CLIENT_TOKEN=test_token
PADDLE_WEBHOOK_SECRET=pdl_ntfset_test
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
  await runWithContext(t, () => emit(PaymentSucceeded, { ...paid, provider: 'paddle' }))
  await t.events.flush()
  expect(fines.get(7)?.paid).toBe(true)
  await t.stop()
})
```

The plugin itself is tested against a stand-in server written from Paddle's documentation, not a real account. Try your own
keys in test mode before you go live.

See the [payments guide](https://temenosjs.github.io/temenos/guides/payments#paddle).
