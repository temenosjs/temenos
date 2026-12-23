# Payments

`payments` takes money on the provider's own payment page (Stripe Checkout, a Razorpay Payment Link, PayPal and [more](#providers)).
Card details never reach your server. The provider remembers every payment; nothing is stored in
your database, so keep your own row keyed by the `reference` you give.

This page is about paying once. For plans that renew, with trials and saved cards, see
[Subscriptions](./subscriptions.md).

```bash
tmn add stripe          # or razorpay, paypal, paddle, mollie, cashfree, paystack
```

## Start a payment

```ts
import { payments } from 'temenos'

const { id, url } = await payments.checkout({
  amount: 25_000, // minor units: 250.00 INR
  currency: 'INR',
  reference: `fine-${fine.id}`, // your own id, 1 to 40 characters
  description: 'Late fee for Dune',
  customerEmail: member.email, // needed by Paystack
  customerPhone: member.phone, // needed by Cashfree, as '+919876543210'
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

Each event also has `provider` (`'stripe'`, `'paypal'`, ...).

Not every provider says when a customer simply leaves the page (see [the table](#providers)), so do not wait for
`PaymentFailed`: treat your own row as abandoned when it is still unpaid after a day or so.

Events are delivered at least once, so make the handler safe to run twice (marking a fine paid
already is). The plugin also counts each provider event once, so a retried webhook is not emitted
twice.

## Providers

One command adds the plugin, its `.use()` and its env variables: `tmn add paypal`. The code that takes payments is
the same for all of them.

| Provider | Good for | [Subscriptions](./subscriptions.md) | `PaymentFailed` when |
|---|---|---|---|
| [Stripe](#stripe) | Most countries | yes | declined later, or the checkout expired |
| [Razorpay](#razorpay) | India | yes | the link expired or was cancelled |
| [PayPal](#paypal) | Customers with a PayPal account, worldwide | no | refused after the customer approved it |
| [Paddle](#paddle) | Selling software worldwide: Paddle handles sales tax and VAT | yes | cancelled in Paddle |
| [Mollie](#mollie) | Europe: iDEAL, Bancontact, SEPA, cards | no | failed, expired or cancelled |
| [Cashfree](#cashfree) | India: UPI, cards, net banking | no | the link expired or was cancelled |
| [Paystack](#paystack) | Nigeria, Ghana, Kenya, South Africa and more | no | never |

The same in all of them:

- The provider calls `POST /payments/webhook` on your app. `prefix` changes the first part of the path.
- For local work use a tunnel (such as `cloudflared` or `ngrok`): a provider cannot call `localhost`.
- Test and live have separate keys and separate webhooks. Set up both.
- A refused request throws the plugin's error (`StripeError`, `PayPalError`, ...) with the provider's reason,
  its `status` and `code`, and `retryable`: `true` for a 429 or a 5xx.

### Stripe

```ts
import { stripe } from '@temenosjs/stripe'

app.use(stripe()) // STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
```

Send the webhook these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`checkout.session.async_payment_failed`, `checkout.session.expired` and `refund.created`.

A delayed payment method (some bank debits) completes unpaid, and Stripe says later whether it succeeded:
`PaymentSucceeded` is emitted only once the money is paid.

### Razorpay

```ts
import { razorpay } from '@temenosjs/razorpay'

app.use(razorpay()) // RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
```

Send the webhook these events: `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled` and
`refund.processed`.

- Each payment link needs a new `reference`: `fine-7-2` for a second try.
- There is no page to return to when the customer leaves, so `cancelUrl` is not used.
- A declined attempt leaves the link open, so `PaymentFailed` is sent only when it expires or is cancelled.

### PayPal

```ts
import { paypal } from '@temenosjs/paypal'

app.use(paypal()) // PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID, PAYPAL_ENVIRONMENT
```

1. In the [PayPal developer dashboard](https://developer.paypal.com/dashboard/), under **Apps & Credentials**, make an
   app. Copy its client id and secret. Sandbox and live each have their own.
2. In the app's settings add a webhook to `https://your-app/payments/webhook` with these events:
   `CHECKOUT.ORDER.APPROVED`, `CHECKOUT.PAYMENT-APPROVAL.REVERSED`, `PAYMENT.CAPTURE.COMPLETED`,
   `PAYMENT.CAPTURE.DECLINED` and `PAYMENT.CAPTURE.REFUNDED`.
3. Copy the webhook's **id** (not a secret: PayPal has none) into `PAYPAL_WEBHOOK_ID`.
4. Set `PAYPAL_ENVIRONMENT` to `sandbox` while testing. Without it the plugin uses `live`.

Good to know:

- **The webhook collects the money.** On PayPal's page the customer only approves the payment; the plugin collects it when
  `CHECKOUT.ORDER.APPROVED` arrives. If the webhook does not reach your app, nobody is charged.
- The customer is back on `successUrl` before that, so show "we are confirming your payment" there, not "paid".
- A checkout nobody pays disappears at PayPal after a while. No event is sent, and `payments.get()` answers `null`.
- HUF, JPY and TWD take whole amounts only. Another amount is refused.

### Paddle

```ts
import { paddle } from '@temenosjs/paddle'

app.use(paddle({ taxCategory: 'saas' })) // PADDLE_API_KEY, PADDLE_CLIENT_TOKEN, PADDLE_WEBHOOK_SECRET
```

Paddle is the seller towards your customer ("merchant of record"): it works out, collects and pays sales tax and VAT.
Its checkout opens on a page of your own site. You do not have to build that page: the plugin serves it at
`GET /payments/checkout`.

1. In Paddle, under **Developer tools > Authentication**, make an API key that may read and write transactions, customers,
   subscriptions, adjustments and customer portal sessions, and a client-side token.
2. Under **Checkout > Checkout settings**, set the default payment link to `https://your-app/payments/checkout`. For live
   payments the domain must be approved by Paddle first (**Website approval**).
3. Under **Developer tools > Notifications**, add a destination `https://your-app/payments/webhook` with the events
   `transaction.completed`, `transaction.canceled`, `transaction.payment_failed`, `adjustment.created`,
   `adjustment.updated` and every `subscription.*`. Put its secret key in `PADDLE_WEBHOOK_SECRET`.

A sandbox key (`pdl_sdbx_...`) talks to Paddle's sandbox by itself.

| Option | Meaning | Default |
|---|---|---|
| `taxCategory` | What you sell, by Paddle's list: `saas`, `ebooks`, `digital-goods`, ... All but `standard` must be allowed for your account | `standard` |
| `taxMode` | `internal`: your price includes tax. `external`: tax is added on top. `location`: as usual where the customer lives | `internal` |
| `checkoutPage` | A page of your own that loads Paddle.js, instead of the plugin's | the default payment link |

Good to know:

- Nothing has to be set up in Paddle's catalog. Each payment and each plan brings its own price.
- Paddle reviews most live refunds. `payments.refund()` answers `pending`, and `PaymentRefunded` follows once it is approved.
- A checkout nobody finishes stays open, so `PaymentFailed` comes only when you cancel it in Paddle.
- With `taxMode: 'external'`, `amount` in the events is what the customer paid, tax included.

### Mollie

```ts
import { mollie } from '@temenosjs/mollie'

app.use(mollie()) // MOLLIE_API_KEY, MOLLIE_WEBHOOK_SECRET, APP_URL
```

1. Copy your API key from the Mollie dashboard, under **Developers > API keys**. `test_...` is for testing.
2. Make up a secret: `openssl rand -hex 32`. Put it in `MOLLIE_WEBHOOK_SECRET`.
3. Set `APP_URL` to the public address of your app (or pass `baseUrl`).

There is no webhook to add in the dashboard: each payment tells Mollie where to call.

Mollie's call has no signature and carries only a payment's id. So the plugin asks Mollie what happened instead of
believing the call, and your secret is part of the address, so that nobody else can make your app ask. Keep the
query string of `/payments/webhook` out of your proxy's logs. When you change the secret, payments that were started
before can no longer report back.

### Cashfree

```ts
import { cashfree } from '@temenosjs/cashfree'

app.use(cashfree()) // CASHFREE_CLIENT_ID, CASHFREE_CLIENT_SECRET, CASHFREE_ENVIRONMENT
```

1. In the Cashfree merchant dashboard, under **Developers > API Keys**, copy the client id and secret. Test and live each
   have their own.
2. Under **Developers > Webhooks**, add `https://your-app/payments/webhook` with the payment link and refund events, in
   version `2023-08-01` or later. There is no separate webhook secret: Cashfree signs with your client secret.
3. Set `CASHFREE_ENVIRONMENT` to `sandbox` while testing. Without it the plugin uses `live`.

Good to know:

- `customerPhone` is required. A checkout without it is refused before Cashfree is asked.
- There is no page to return to when the customer leaves, so `cancelUrl` is not used.
- Make refunds with `payments.refund()`. For a refund made in the dashboard, Cashfree may not say which payment link it
  belongs to, and then there is no `PaymentRefunded`.

### Paystack

```ts
import { paystack } from '@temenosjs/paystack'

app.use(paystack()) // PAYSTACK_SECRET_KEY, PAYSTACK_WEBHOOK_SECRET
```

1. In the Paystack dashboard, under **Developers > API configuration**, copy the secret key and generate a **webhook signing
   secret** (`whsec_...`). Paystack signs the way the plugin checks only once there is one.
2. In the same place set the webhook URL to `https://your-app/payments/webhook`.

Good to know:

- `customerEmail` is required. A checkout without it is refused before Paystack is asked.
- Paystack sends nothing when a payment fails or is abandoned. There is no `PaymentFailed`, and `payments.get()` keeps
  answering `pending`.
- `description` shows in your dashboard, not to the customer.

## Two providers in one app

An app can have several, such as Stripe and Razorpay together (since 1.13). Add both; `tmn add` gives the second one its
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
`/payments/razorpay/webhook` for the second (Paddle's checkout page moves along, to `/payments/paddle/checkout`). Two providers on one address stop the app at startup.

## Testing

There is no fake payment provider, on purpose. In tests give the app your own through the overrides:
`testApp(app, { overrides: [[Payments, fake]] })`, and emit the events your handlers listen to.
The plugins' own tests run against stand-in servers written from the providers' documentation, not a
real account: try your keys in the provider's test mode before going live.

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `payments.checkout() needs a Payments provider` | No payment plugin is installed | `tmn add stripe`, or another |
| `Paystack needs the email address of the customer` | `customerEmail` is missing | Pass it |
| `Cashfree needs the phone number of the customer` | `customerPhone` is missing | Pass it |
| `mollie(): set APP_URL to the public address` | Mollie has nowhere to call | Set `APP_URL`; use a tunnel's address for local work |
| `Paddle returned no checkout url` | No default payment link in Paddle | Set it to `https://your-app/payments/checkout` |
| The customer approved on PayPal and was not charged | PayPal's webhook does not reach the app | Check the address and that `CHECKOUT.ORDER.APPROVED` is selected |
| `401 INVALID_SIGNATURE` on `/payments/webhook` | The webhook secret (for PayPal the webhook id) is another one's | Copy it again; test and live have their own |
| Paid, and no event | The provider does not send that event | Add the events listed above in its dashboard |
