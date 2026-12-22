# Payments

`payments` takes money on the provider's own payment page (Stripe Checkout, a Razorpay Payment Link).
Card details never reach your server. The provider remembers every payment; nothing is stored in
your database, so keep your own row keyed by the `reference` you give.

This page is about paying once. For plans that renew, with trials and saved cards, see
[Subscriptions](./subscriptions.md).

```bash
tmn add stripe          # or: tmn add razorpay
```

## Start a payment

```ts
import { payments } from 'temenos'

const { id, url } = await payments.checkout({
  amount: 25_000, // minor units: 250.00 INR
  currency: 'INR',
  reference: `fine-${fine.id}`, // your own id, 1 to 40 characters
  description: 'Late fee for Dune',
  customerEmail: member.email,
  successUrl: 'https://library.example.com/fines/paid',
  cancelUrl: 'https://library.example.com/fines',
})
// redirect the member to `url`; keep `id` if you want to ask about it later
```

`payments.get(id)` returns `{ id, reference, state, amount, currency }` (`state` is `pending`,
`paid`, `expired` or `cancelled`) or `null` for an id the provider does not know.
`payments.refund(id, { amount })` refunds a paid checkout, all of it when `amount` is left out.

## Hear that it was paid

The redirect to `successUrl` proves nothing: anyone can open that address. The money is confirmed by
the provider calling `POST /payments/webhook`, which the plugin mounts, verifies (see
[webhooks](./webhooks.md)) and turns into events:

| Event | When | Data |
|---|---|---|
| `PaymentSucceeded` | The customer paid | `paymentId`, `reference`, `amount`, `currency` |
| `PaymentFailed` | The checkout ended unpaid | the same plus `reason`: `failed`, `expired`, `cancelled` |
| `PaymentRefunded` | A refund was made, here or in the dashboard | the same; `amount` is the refunded part |

```ts
import { on, PaymentSucceeded } from 'temenos'

export const fineListeners = on(PaymentSucceeded, async function markFinePaid({ reference }) {
  await fineService.markPaid(reference.replace('fine-', ''))
})
```

Each event also has `provider` (`'stripe'` or `'razorpay'`).

Events are delivered at least once, so make the handler safe to run twice (marking a fine paid
already is). The plugin also counts each provider event once, so a retried webhook is not emitted
twice.

## Set up the provider

| | Stripe | Razorpay |
|---|---|---|
| Environment | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` |
| Hosted page | Checkout Session | Payment Link |
| Webhook events to send | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created` | `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`, `refund.processed` |

Point the provider's webhook at `https://your-app/payments/webhook` (change the path with the
`prefix` option). Use a tunnel for local work; both providers need a public address.

Differences to know:

- **Razorpay** needs a new `reference` for each payment link (`fine-7-2` for a second try), has no
  page to return to when the customer leaves (`cancelUrl` is not used), and keeps a link open after
  a declined attempt, so `PaymentFailed` is sent only when it expires or is cancelled.
- **Stripe** sends a delayed payment method (some bank debits) as completed but unpaid, then tells
  you later whether it succeeded: `PaymentSucceeded` is emitted only once the money is paid.
- Both providers answer errors with `StripeError` or `RazorpayError` (`status`, `code`, `retryable`).

## Two providers in one app

Since 1.13 an app can use Stripe and Razorpay together. Add both; `tmn add` gives the second one its
own webhook address:

```bash
tmn add stripe
tmn add razorpay        # .use(razorpay({ prefix: '/payments/razorpay' }))
```

Then say which one you mean in every call:

```ts
const provider = member.country === 'IN' ? 'razorpay' : 'stripe'
const { id, url } = await payments.checkout({ ...request, provider })

await payments.refund(id, { provider }) // keep `provider` next to `id` in your row
```

`payments.*` and `subscriptions.*` all take it. A call without one is refused rather than guessed,
because a wrong guess charges someone in the wrong account. Events say where they came from in
`provider`. In the dashboards, set `/payments/webhook` for the first and
`/payments/razorpay/webhook` for the second. Two providers on one address stop the app at startup.

## Testing

There is no fake payment provider, on purpose. In tests give the app your own through the overrides:
`testApp(app, { overrides: [[Payments, fake]] })`, and emit the events your handlers listen to.
The plugins' own tests run against stand-in servers written from the providers' documentation, not a
real account: try your keys in the provider's test mode before going live.
