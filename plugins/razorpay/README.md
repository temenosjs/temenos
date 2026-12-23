# @temenosjs/razorpay

Takes payments and runs subscriptions with [Razorpay](https://razorpay.com), with UPI, cards, netbanking and wallets. Customers pay on Razorpay's own page, so no card number ever reaches your app. Your code calls [`payments`](https://temenosjs.github.io/temenos/guides/payments) and [`subscriptions`](https://temenosjs.github.io/temenos/guides/subscriptions); this plugin talks to Razorpay's REST API. There is no SDK to install.

## Install

```bash
bunx temenos add razorpay
```

This adds the package, writes `.use(razorpay())` in `src/app.ts` and lists the variables in `.env.example`. The plugin also adds the route `POST /payments/webhook`, where Razorpay tells your app what was paid.

## Set it up

1. In the Razorpay Dashboard, switch to **Test Mode**. Open **Account & Settings, API Keys** and generate a key. The secret is shown once.
2. Think of a long random webhook secret (`openssl rand -hex 32`) and put all three in `.env`:

   ```bash
   RAZORPAY_KEY_ID=rzp_test_...
   RAZORPAY_KEY_SECRET=...
   RAZORPAY_WEBHOOK_SECRET=...
   ```

3. Open **Account & Settings, Webhooks, Add New Webhook**. Give the address `https://your-app/payments/webhook`, the same secret, and these events:

   | For | Events |
   |---|---|
   | Payments | `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`, `refund.processed` |
   | Subscriptions, as well | every `subscription.*` event |

Razorpay does not accept `localhost` as an address. On your machine, open a tunnel and give Razorpay its address:

```bash
cloudflared tunnel --url http://localhost:3000
```

For subscriptions, turn on Subscriptions in the Dashboard first.

## Usage

```ts
// src/app.ts
import { razorpay } from '@temenosjs/razorpay'
import { createApp } from 'temenos'
import { fineListeners, finePaymentRoutes } from './modules/fines/fines.payments'

export const app = createApp()
  .use(razorpay()) // RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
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

Mark it paid when Razorpay says so:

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
| `PaymentFailed` | The link expired or was cancelled. A declined try is not the end: the customer can try again on the same page |
| `PaymentRefunded` | A refund went through |

`payments.refund(id)` gives the money back, all of it or an `amount`. `payments.get(id)` asks Razorpay how a payment stands.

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

### What is different at Razorpay

- Each payment link needs a `reference` that was never used before, so add something to it for every try, as above.
- The customer has no page to return to when they give up, so `cancelUrl` is not used.
- Subscriptions run for ten years. Cancelling during a trial ends it at once, a cancellation cannot be taken back, and someone who pays by UPI or e-mandate cannot change plan.

## Options

| Option | Default | What it does |
|---|---|---|
| `prefix` | `/payments` | Where the webhook route is: `<prefix>/webhook` |
| `apiBase` | Razorpay's | Another address for the API, such as a stand-in in a test |
| `timeout` | `30000` | How long a call may take, in ms |

## Environment variables

| Variable | What it is |
|---|---|
| `RAZORPAY_KEY_ID` | The key's id, `rzp_test_...` or `rzp_live_...` |
| `RAZORPAY_KEY_SECRET` | The key's secret |
| `RAZORPAY_WEBHOOK_SECRET` | The secret you typed on the webhook's page |

The app does not start without them.

## When it fails

A refused call throws `RazorpayError` with the `status`, Razorpay's own `code`, and `retryable`, which says whether the same call may work in a moment. Uncaught, the client gets a `500` and the error is in the log.

| What you see | Why | Fix |
|---|---|---|
| The customer paid and nothing happened | The webhook does not reach the app | Check its address and events in the Dashboard. `localhost` never works |
| The webhook answers `401` | The secrets differ | Type the same one in the Dashboard and in `RAZORPAY_WEBHOOK_SECRET` |
| `reference` was used before | The link for it exists already | Use a new `reference` for each try |

## Going live

1. Pay, refund and let a payment fail in test mode first. The plugin's own tests run against a stand-in written from Razorpay's documentation, not a real account.
2. Switch the Dashboard to Live Mode and do the setup again: live mode has its own keys and webhooks.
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
RAZORPAY_KEY_ID=test
RAZORPAY_KEY_SECRET=test
RAZORPAY_WEBHOOK_SECRET=test
```

An app can have Stripe and Razorpay side by side: see [two providers in one app](https://temenosjs.github.io/temenos/guides/payments#two-providers-in-one-app). More in the [payments guide](https://temenosjs.github.io/temenos/guides/payments) and the [subscriptions guide](https://temenosjs.github.io/temenos/guides/subscriptions).
