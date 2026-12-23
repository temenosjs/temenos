# Subscriptions

`subscriptions` charges a customer every week, month, quarter or year, on Stripe, Razorpay or Paddle. The customer enters a card once, on the provider's page. The provider saves it, charges it each period and tries again when a charge is declined. Your app hears about each step as an event. Since 1.13.

For a single payment, see [Payments](/guides/payments).

## Quick start

```bash
tmn add stripe          # or razorpay, or paddle (it also handles sales tax)
```

Declare what people can subscribe to. Prices are in minor units (paise, cents), per currency:

```ts include=snippets/subscriptions/membership.ts#plans
```

There is nothing to create in the provider's dashboard and no price id to copy: the plugin makes each plan there the first time someone subscribes to it, in your test account and in your live one.

Start a subscription and send the customer to `url`:

```ts
import { subscriptions } from 'temenos'

const { url } = await subscriptions.start({
  plan: plans.reader,
  currency: 'INR', // needed when the plan has several
  reference: member.id, // your own id, 1 to 40 characters
  customerEmail: member.email,
  successUrl: 'https://library.example.com/membership?done',
  cancelUrl: 'https://library.example.com/membership',
})
```

Someone who lands on `successUrl` has not proved anything: anyone can open that address. The subscription counts once the provider's webhook says so, which is the next step.

## Save what the provider tells you

Temenos JS stores nothing for you, so keep a table of your own. `SubscriptionChanged` always carries the whole subscription as the provider has it now, so one listener that saves it is enough for every case: started, trial over, renewed, declined, changed, cancelled, ended.

```ts include=snippets/subscriptions/membership.ts#table
```

```ts include=snippets/subscriptions/membership.ts#listen
```

Events can arrive twice or late. The `setWhere` line keeps the newer row, by `checkedAt`.

**Note:** with an [outbox table](/guides/events) an event survives a restart between the webhook and your listener.

## Give access

`access` is `true` while the customer should have what they pay for. Check it in the service, so routes, jobs and scripts follow the same rule:

```ts include=snippets/subscriptions/membership.ts#service
```

| `state` | Meaning | `access` |
|---|---|---|
| `pending` | The first payment has not gone through yet | `false` |
| `trialing` | In the trial; the card is saved and charged when it ends | `true` |
| `active` | Paid up | `true` |
| `past_due` | The last charge was declined and the provider is trying again | `true` |
| `unpaid` | Every retry failed | `false` |
| `paused` | Paused in the provider's dashboard | `false` |
| `ended` | Cancelled, completed or never started. It cannot be started again | `false` |

`past_due` keeps access on purpose: most declined cards work again within days. To be stricter, check `state` yourself.

## Change, cancel and manage

```ts include=snippets/subscriptions/membership.ts#routes
```

| Call | What it does |
|---|---|
| `subscriptions.get(id)` | The subscription as the provider has it now, or `null` |
| `subscriptions.change(id, { plan, quantity })` | Moves to another plan, another quantity, or both, at once. The provider works out the difference for the rest of the period |
| `subscriptions.cancel(id)` | Stops renewing. The customer keeps access until the period ends; `cancelsAt` says when |
| `subscriptions.cancel(id, { now: true })` | Ends it at once |
| `subscriptions.uncancel(id)` | Takes back a cancellation that has not happened yet (not on Razorpay) |
| `subscriptions.manage(id, { returnUrl })` | A page on the provider's site where the customer changes the saved card |

Cancelling refunds nothing. Refund in the provider's dashboard.

## Trials

Set `trialDays` on the plan. The customer enters a card at the start and pays nothing until the trial ends. Pass `trialDays: 0` to `start()` for someone who has had a trial, as the service above does; otherwise they can cancel and start a new one each time.

## Seats

`quantity` multiplies the price: `start({ quantity: 5, ... })` for five seats, and `change(id, { quantity: 6 })` when one is added.

## When a renewal is declined

The provider retries by itself (Razorpay once a day for three days; Stripe and Paddle by the settings in your dashboard). Each decline emits `SubscriptionPaymentFailed`. Send the customer to the page where they can change the card:

```ts include=snippets/subscriptions/membership.ts#failed
```

## Events

| Event | When | Data |
|---|---|---|
| `SubscriptionChanged` | Anything about it changed | `id`, `provider`, `reference`, `plan`, `quantity`, `state`, `access`, `amount`, `currency`, `periodEnd`, `trialEnd`, `cancelsAt`, `customerId`, `checkedAt` |
| `SubscriptionPaid` | The first payment and every renewal | `subscriptionId`, `provider`, `reference`, `plan`, `paymentId`, `amount`, `currency`, `periodEnd` |
| `SubscriptionPaymentFailed` | A renewal was declined | `subscriptionId`, `provider`, `reference`, `plan`, `amount`, `currency`, `retryAt` (`null`: no more tries, or on Paddle: it does not say when) |

Use `SubscriptionPaid` for receipts and bookkeeping, with `paymentId` as the unique key. Use `SubscriptionChanged` for access.

A subscription you made in the dashboard has no `reference`, so its events are ignored. To bring one in, add the metadata (Stripe), note (Razorpay) or custom data (Paddle) `temenos_reference` with your id.

## Change a price

Change it in `definePlans()`. New subscribers pay the new price. Existing ones keep theirs until you call `subscriptions.change(id, { plan })`. Do not rename a plan's key (`reader`): it is what your rows and events call it.

## Set up the provider

Point the provider's webhook at `https://your-app/payments/webhook` and add these events to the ones in [Payments](/guides/payments#providers):

| | Stripe | Razorpay | Paddle |
|---|---|---|---|
| Turn on | The customer portal (Settings, Billing), for `manage()` | Subscriptions | Nothing more than for [payments](/guides/payments#paddle) |
| Webhook events | `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.paid`, `invoice.payment_failed` | every `subscription.*` event | every `subscription.*` event, `transaction.completed`, `transaction.payment_failed` |

## What differs between them

| | Stripe | Razorpay | Paddle |
|---|---|---|---|
| After subscribing | The customer lands on `successUrl` | Razorpay shows its own confirmation; `successUrl` and `cancelUrl` are not used | The customer lands on `successUrl` |
| `customerEmail` | Filled in for the customer | Razorpay asks the customer | Filled in for the customer |
| How long it runs | Until cancelled | Ten years, then it ends (Razorpay needs an end) | Until cancelled |
| `cancel()` during a trial | Access until the trial ends | Ends at once | Access until the trial ends |
| `uncancel()` | Yes | No: a `RazorpayError` | Yes |
| `cancelsAt` | Always known | In the answer of `cancel()` and the event it emits. Razorpay does not report it later, so a later event may carry `null` | Always known |
| `change()` | Any card subscription. The difference is charged now; if the card is declined, a `StripeError` and nothing changes | Not for customers who pay by UPI or e-mandate: a `RazorpayError` | As Stripe, with a `PaddleError`. Not while a renewal is unpaid (`past_due`) |
| `manage()` | The customer portal, at any time | The subscription's page, for a declined charge (`past_due` or `unpaid`) | Paddle's customer portal, at any time. `returnUrl` is not used |
| Every retry failed | `unpaid` or `ended`, as set in the dashboard | `unpaid` | `ended`, `paused` or still `past_due`, as set in the dashboard |
| Sales tax and VAT | Yours to handle | Yours to handle | Paddle works it out and pays it |

Charging a saved card yourself, outside a plan, is not supported.

The PayPal, Mollie, Cashfree and Paystack plugins take single payments only. `subscriptions.*` on them is refused with a message that says so.

## Stripe and Razorpay together

An app can have both, such as Razorpay for customers in India and Stripe for everyone else. See [two providers in one app](/guides/payments#two-providers-in-one-app).

## Testing

Give the app a stand-in, and emit the events the provider's webhook would lead to:

```ts include=snippets/subscriptions/membership.test.ts#fake
```

```ts include=snippets/subscriptions/membership.test.ts#test
```

The plugins' own tests run against stand-in servers written from the providers' documentation, not a real account. Try your keys in the provider's test mode before going live: one subscription, one renewal (Stripe's test clocks move time for you) and one cancellation.

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `plan 'reader' has prices in INR, USD, so say which` | `start()` without `currency` | Pass `currency` |
| `plan 'family' has no price in USD` | The plan is not sold in that currency, or `change()` moves a customer who pays in it | Add the price to the plan |
| `This app has several Payments providers` | Two providers and no `provider` in the call | Pass `provider`; your row has it |
| The customer paid and has no access | The webhook does not send the subscription events | Add the events above in the provider's dashboard |
| `SubscriptionChanged` never fires for one customer | The subscription was made in the dashboard | Add `temenos_reference` to it |

## Related

- [Payments](/guides/payments)
- [Events](/guides/events)
- [Webhooks](/guides/webhooks)
- [A SaaS backend](/guides/path-saas)
- [Rate limits by plan](/guides/rate-limiting)
