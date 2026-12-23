# Webhooks

This page is about **receiving** webhooks. To send your own events to your customers, see
[Send webhooks to your customers](./outgoing-webhooks.md).

A provider (a payment gateway, a mail service) calls your API when something happens. Nobody is
logged in, so the proof that the call is real is a **signature** the provider computes with a secret
you share. `verifyWebhook` checks it.

```ts include=snippets/webhooks/webhooks.ts#routes
```

Pass it as the route's `webhook` option. The route then needs no login and no CSRF check, and the
handler runs only for a genuine, fresh, first-time delivery. There is no logged-in user, so `user`
is not usable in the handler (a `public: true` module, as above, makes that explicit).

## Providers

| Provider | Header | Signs | Fresh for |
|---|---|---|---|
| `'stripe'` | `Stripe-Signature` | timestamp + body | 5 minutes |
| `'github'` | `X-Hub-Signature-256` | body | the same signed body again refused for 24 h |
| `'razorpay'` | `X-Razorpay-Signature` | body | the same signed body again refused for 24 h |
| `'paypal'` | `PayPal-Transmission-Sig` | id + time + webhook id + body | older than 4 days refused (PayPal retries for 3); repeat of the transmission refused for 4 days |
| `'paddle'` | `Paddle-Signature` | timestamp + body | 5 minutes |
| `'paystack'` | `Paystack-Signature` | timestamp + body | 5 minutes |
| `'cashfree'` | `X-Webhook-Signature` | timestamp + body | 24 h |
| `'standard'` | `webhook-*` or `svix-*` | id + timestamp + body | 5 minutes |

`'standard'` is the Standard Webhooks scheme, which Svix and Resend use. The secret is the whole
`whsec_…` string you copy from the provider's dashboard; for `'standard'` Temenos JS decodes it for you.

Two providers want something else as the secret:

- **PayPal** signs with a certificate, not a shared secret. Pass the webhook's **id**, which PayPal shows
  next to the webhook. The certificate is downloaded from PayPal once and kept; an address that is not
  PayPal's is never followed.
- **Cashfree** signs with your API client secret, so pass that.

For Paystack, generate a webhook signing secret (`whsec_…`) in its dashboard. Its old
`X-Paystack-Signature` header is not accepted, because it has no timestamp.

## What it checks, in order

1. **The signature**, over the exact bytes received (the body schema still sees parsed JSON).
   Forged, altered or unsigned: `401 INVALID_SIGNATURE`. Compared in constant time.
2. **The timestamp**, for providers that sign one. A genuine signature on a request older (or newer)
   than `tolerance`: `401 WEBHOOK_EXPIRED`.
3. **Replay.** The same delivery again within the window: `401 WEBHOOK_REPLAYED`.

The signature goes first, so someone without the secret learns nothing about the other rules.

A delivery whose handler then **fails** is not remembered: the provider retries, and the retry is
let through. Answer a webhook quickly and do slow work in a job.

## Secrets and options

- `verifyWebhook(provider, secret, { tolerance })`. `tolerance` is how long a delivery counts as
  fresh and how long it is remembered; the defaults above suit most providers.
- PayPal retries a failed delivery for three days, so its window is four. A delivery sent again by
  hand from PayPal's dashboard later than that can be refused as expired: raise `tolerance` for it.
- Give a **list** of secrets while rotating: any one of them is accepted.
- Give a **function** (`() => secret`) when the secret is known only later, such as inside a plugin
  that reads it when it starts; it is read on the first delivery.
- An empty secret (an unset environment variable) stops the app at startup, never silently accepting
  everything.

## Good to know

- Remembered deliveries are kept in memory, per process and per route. With two instances a replay
  that reaches the other one is not caught, unless `@temenosjs/redis` is installed (see [cache](cache.md)):
  then deliveries are remembered there. A Redis that is down falls back to the instance's memory.
- The raw body is read before validation. A valid signature on invalid JSON is `400`.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Always `401 INVALID_SIGNATURE` | Wrong secret, or a proxy rewrote the body | Copy the secret again; do not parse and re-serialize in front of the app |
| `401 WEBHOOK_EXPIRED` for real deliveries | Your server clock is off | Sync the clock (NTP), or widen `tolerance` |
| `401 WEBHOOK_REPLAYED` on the provider's retry | The first attempt answered `2xx` | That is a delivery already handled; nothing to fix |
| App will not start: `the secret is empty` | The environment variable is not set | Set it |

Taking payments? The [payment plugins](./payments.md#providers) mount and verify this route for you: see [payments](./payments.md) and [subscriptions](./subscriptions.md).
