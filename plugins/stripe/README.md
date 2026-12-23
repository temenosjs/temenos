# @temenosjs/stripe

Takes payments and runs subscriptions with [Stripe](https://stripe.com). Customers pay on Stripe's own page, so no card number ever reaches your app. Your code calls [`payments`](https://temenosjs.github.io/temenos/guides/payments) and [`subscriptions`](https://temenosjs.github.io/temenos/guides/subscriptions); this plugin talks to Stripe's REST API. There is no SDK to install.

## Install

```bash
bunx temenos add stripe
```

This adds the package, writes `.use(stripe())` in `src/app.ts` and lists the variables in `.env.example`. The plugin also adds the route `POST /payments/webhook`, where Stripe tells your app what was paid.

## Set it up

1. In the Stripe Dashboard, turn on test mode or open a sandbox, and copy the secret key from the API keys page.
2. Put it in `.env`:

   ```bash
   STRIPE_SECRET_KEY=sk_test_...
   STRIPE_WEBHOOK_SECRET=whsec_...
   ```

3. Get the webhook secret. On your machine, the [Stripe CLI](https://docs.stripe.com/stripe-cli) sends the events to your app and prints the secret when it starts:

   ```bash
   stripe login
   stripe listen --all-snapshot --forward-to http://localhost:3000/payments/webhook
   ```

4. In production, add an endpoint in the Dashboard with the address `https://your-app/payments/webhook`. Its page shows its own secret. Choose these events:

   | For | Events |
   |---|---|
   | Payments | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created` |
   | Subscriptions, as well | `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.paid`, `invoice.payment_failed` |

To pay in test mode, use the card `4242 4242 4242 4242` with any later date and any code.

## Usage

```ts
// src/app.ts
import { stripe } from '@temenosjs/stripe'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp()
  .use(stripe()) // STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
  .use(fineListeners)
  .use(finePaymentRoutes)
```

Start a payment and send the customer to the page in `url`:

```ts
// src/modules/fines/fines.payments.ts
export const finePaymentRoutes = routes('/fines', { errors: FineError }).post(
  '/:id/pay',
  async ({ params, user }) => {
    const fine = await fineService.findOpen(params.id, user.id)
    const { url } = await payments.checkout({
      amount: fine.amount, // 25_000 is 250.00 INR
      currency: 'INR',
      reference: `fine-${fine.id}-${Date.now()}`, // a new one for every try
      description: 'Late fee',
      successUrl: 'https://library.example/fines?paid',
      cancelUrl: 'https://library.example/fines',
    })
    return { url } // send the member to this page
  },
  { params: t.Object({ id: t.String() }) },
)
```

The amount comes from your own database, never from the request. It is in the smallest unit of the currency: paise or cents.

Mark it paid when Stripe says so:

```ts
// the provider says the money arrived; the visit to successUrl proves nothing
export const fineListeners = on(PaymentSucceeded, async function markFinePaid({ reference }) {
  const [, fineId] = reference.split('-')
  if (fineId) await fineService.markPaid(fineId)
})
```

The visit to `successUrl` proves nothing, since anyone can open that address. Only the event does. The plugin checks the signature of every webhook, and the same one sent twice counts once.

| Event | When |
|---|---|
| `PaymentSucceeded` | The money is paid |
| `PaymentFailed` | The page expired, or a slow payment method was declined in the end |
| `PaymentRefunded` | A refund went through |

`payments.refund(id)` gives the money back, all of it or an `amount`. `payments.get(id)` asks Stripe how a payment stands.

### Subscriptions

Declare what people can subscribe to. There is nothing to create in the dashboard:

```ts
// src/modules/membership/membership.plans.ts
export const plans = definePlans({
  reader: {
    name: 'Reader',
    price: { INR: 19_900, USD: 400 }, // paise and cents: 199.00 INR or 4.00 USD
    every: 'month',
    trialDays: 14,
  },
  family: { name: 'Family', price: { INR: 199_900, USD: 4_000 }, every: 'year' },
})
```

`subscriptions.start` gives a page to send the customer to, and `SubscriptionChanged` tells you when access begins and ends. The [subscriptions guide](https://temenosjs.github.io/temenos/guides/subscriptions) has the whole flow.

For `subscriptions.manage()`, turn on the customer portal in the Dashboard under Settings, Billing.

## Options

| Option | Default | What it does |
|---|---|---|
| `prefix` | `/payments` | Where the webhook route is: `<prefix>/webhook` |
| `apiBase` | Stripe's | Another address for the API, such as a stand-in in a test |
| `timeout` | `30000` | How long a call may take, in ms |

## Environment variables

| Variable | What it is |
|---|---|
| `STRIPE_SECRET_KEY` | The secret key, `sk_test_...` or `sk_live_...` |
| `STRIPE_WEBHOOK_SECRET` | The secret of the webhook endpoint, `whsec_...` |

The app does not start without them.

## When it fails

A refused call throws `StripeError` with the `status`, Stripe's own `code`, and `retryable`, which says whether the same call may work in a moment. Uncaught, the client gets a `500` and the error is in the log.

| What you see | Why | Fix |
|---|---|---|
| The customer paid and nothing happened | The webhook does not reach the app | Look at the endpoint's deliveries in the Dashboard; check the address and the chosen events |
| The webhook answers `401` | The secret belongs to another endpoint, or to test mode | Copy the secret of this endpoint. `stripe listen` has its own |
| Status 401 from Stripe | A wrong key | Copy the secret key again, not the publishable one |

## Going live

1. Pay, refund and let a payment fail in test mode first. The plugin's own tests run against a stand-in written from Stripe's documentation, not a real account.
2. Add the webhook endpoint in live mode too: live mode has its own keys, endpoints and secrets.
3. Put the live keys in your host's settings, never in the code.

## Testing

Give the app a provider of your own, and emit the event the webhook would lead to:

```ts
const asked: { amount: number; reference: string }[] = []
const fakePayments: PaymentsProvider = {
  checkout: async ({ amount, reference }) => {
    asked.push({ amount, reference })
    return { id: 'pay-1', url: 'https://pay.example/1' }
  },
  get: async () => null,
  refund: async (id) => ({ id, state: 'succeeded', amount: 0, currency: 'INR' }),
}

it('a fine is paid when the provider says so', async () => {
  const t = testApp(app, { overrides: [[Payments, fakePayments]] })
  const { data } = await t.as('asha').fines({ id: '7' }).pay.post()
  expect(data?.url).toBe('https://pay.example/1')

  // what the plugin emits when the provider calls the webhook
  const { amount, reference } = asked[0] ?? { amount: 0, reference: '' }
  const event = { paymentId: 'pay-1', provider: 'stripe', currency: 'INR', amount, reference }
  await runWithContext(app, () => emit(PaymentSucceeded, event))
  await t.events.flush()
  expect((await t.as('asha').fines({ id: '7' }).pay.post()).status).toBe(404) // nothing left to pay
  await t.stop()
})
```

The plugin still reads its variables when the app is made. Give it placeholders in `.env.test`, which `bun test` reads:

```bash
# .env.test
STRIPE_SECRET_KEY=test
STRIPE_WEBHOOK_SECRET=test
```

An app can have Stripe and Razorpay side by side: see [two providers in one app](https://temenosjs.github.io/temenos/guides/payments#two-providers-in-one-app). More in the [payments guide](https://temenosjs.github.io/temenos/guides/payments) and the [subscriptions guide](https://temenosjs.github.io/temenos/guides/subscriptions).
