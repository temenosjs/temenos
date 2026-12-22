import {
  type Checkout,
  type CheckoutRequest,
  cache,
  definePlugin,
  emit,
  type Payment,
  PaymentFailed,
  PaymentRefunded,
  PaymentSucceeded,
  Payments,
  type Refund,
  routes,
  t,
  verifyWebhook,
} from 'temenos'
import { StripeError } from './error'
import { stripeSubscriptions } from './subscriptions'

export { StripeError } from './error'

export interface StripeOptions {
  /** Where the webhook route is mounted: `POST {prefix}/webhook`. Default `/payments`. */
  prefix?: string
  /** Stripe's API address. Default `https://api.stripe.com`. */
  apiBase?: string
  /** How long a request may take, in milliseconds. Default 30 000. */
  timeout?: number
}

interface Session {
  id: string
  mode?: string | null
  url?: string | null
  status?: string | null
  payment_status?: string | null
  amount_total?: number | null
  currency?: string | null
  client_reference_id?: string | null
  payment_intent?: string | null
}

interface StripeEvent {
  id: string
  type: string
  data: { object: Record<string, unknown> }
}

/** `a[b][c]=1` form encoding of nested values, as the API expects. */
function encode(params: Record<string, unknown>): string {
  const out = new URLSearchParams()
  const walk = (prefix: string, value: unknown) => {
    if (value === undefined || value === null) return
    if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(`${prefix}[${k}]`, v)
    } else out.append(prefix, String(value))
  }
  for (const [key, value] of Object.entries(params)) walk(key, value)
  return out.toString()
}

const toState = (session: Session): Payment['state'] =>
  session.payment_status === 'paid' ? 'paid' : session.status === 'expired' ? 'expired' : 'pending'

/**
 * Takes payments with Stripe Checkout (hosted page). Provides the `Payments` contract and mounts
 * `POST /payments/webhook`, which verifies Stripe's signature and turns what it hears into the
 * `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded` events. Keys come from
 * `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. In the Stripe dashboard send the endpoint these
 * events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
 * `checkout.session.async_payment_failed`, `checkout.session.expired` and `refund.created`.
 * Stripe is the record of payments; nothing is stored in your database.
 *
 * Runs `subscriptions.*` on Stripe Billing: a plan becomes a product and a price at Stripe the first
 * time someone subscribes, and `subscriptions.manage()` opens the customer portal (turn it on once in
 * the dashboard). For `SubscriptionChanged`, `SubscriptionPaid` and `SubscriptionPaymentFailed` also
 * send `customer.subscription.created`, `customer.subscription.updated`,
 * `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`,
 * `invoice.paid` and `invoice.payment_failed`.
 *
 * @example
 * // src/app.ts
 * import { stripe } from '@temenosjs/stripe'
 *
 * export const app = createApp().use(stripe()).use(fineModule)
 */
export function stripe(options: StripeOptions = {}) {
  const prefix = (options.prefix ?? '/payments').replace(/\/$/, '')
  const base = (options.apiBase ?? 'https://api.stripe.com').replace(/\/$/, '')
  const timeout = options.timeout ?? 30_000
  let secretKey = ''
  /** Read by the webhook guard on the first delivery: the secret is known only once the plugin starts. */
  let webhookSecret: string | undefined

  async function call<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    const query = method === 'GET' && params ? `?${encode(params)}` : ''
    const response = await fetch(`${base}${path}${query}`, {
      method,
      headers: {
        authorization: `Bearer ${secretKey}`,
        ...(method === 'POST' && { 'content-type': 'application/x-www-form-urlencoded' }),
      },
      ...(method === 'POST' && params && { body: encode(params) }),
      signal: AbortSignal.timeout(timeout),
    })
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string; code?: string }
    }
    if (!response.ok) {
      throw new StripeError(
        body.error?.message ?? `Stripe answered ${response.status}`,
        response.status,
        body.error?.code,
        response.status === 429 || response.status >= 500,
      )
    }
    return body as T
  }

  const billing = stripeSubscriptions(call)

  const session = (id: string) =>
    call<Session>('GET', `/v1/checkout/sessions/${encodeURIComponent(id)}`)

  /** Counts each Stripe event once, so a retried delivery does not emit twice. */
  const seen = new Map<string, number>()
  async function first(eventId: string): Promise<boolean> {
    const key = `temenos:stripe:event:${eventId}`
    try {
      return (await cache.increment(key, { ttl: 3 * 24 * 3600 })) === 1
    } catch {
      // no shared counter: this process's memory still catches a repeat to the same instance
      const now = Date.now()
      for (const [k, until] of seen) if (until <= now) seen.delete(k)
      if (seen.has(key)) return false
      seen.set(key, now + 3 * 24 * 3600_000)
      return true
    }
  }
  const forget = async (eventId: string) => {
    seen.delete(`temenos:stripe:event:${eventId}`)
    await cache.delete(`temenos:stripe:event:${eventId}`)
  }

  const money = (s: Session) => ({
    paymentId: s.id,
    reference: s.client_reference_id ?? '',
    amount: s.amount_total ?? 0,
    currency: (s.currency ?? '').toUpperCase(),
    provider: 'stripe',
  })

  async function handle(event: StripeEvent): Promise<void> {
    const object = event.data.object
    if (await billing.handle(event.type, object)) return
    // a checkout that starts a subscription is told by the subscription's own events
    if (object.mode === 'subscription') return
    switch (event.type) {
      case 'checkout.session.completed': {
        // a delayed payment method completes unpaid: its own event tells when the money arrives
        if (object.payment_status === 'paid') emit(PaymentSucceeded, money(object as never))
        return
      }
      case 'checkout.session.async_payment_succeeded':
        return emit(PaymentSucceeded, money(object as never))
      case 'checkout.session.async_payment_failed':
        return emit(PaymentFailed, { ...money(object as never), reason: 'failed' })
      case 'checkout.session.expired':
        return emit(PaymentFailed, { ...money(object as never), reason: 'expired' })
      case 'refund.created': {
        const intent = object.payment_intent
        if (object.status === 'failed' || typeof intent !== 'string') return
        // a refund does not say which checkout it belongs to: ask for the session of its payment
        const found = await call<{ data: Session[] }>('GET', '/v1/checkout/sessions', {
          payment_intent: intent,
          limit: 1,
        })
        const checkout = found.data[0]
        // not a payment made through payments.checkout()
        if (!checkout || checkout.mode === 'subscription') return
        emit(PaymentRefunded, {
          ...money(checkout),
          amount: Number(object.amount),
          currency: String(object.currency).toUpperCase(),
        })
      }
    }
  }

  return definePlugin({
    name: 'stripe',
    temenos: '^1',
    provides: Payments,
    env: {
      STRIPE_SECRET_KEY: t.String({ minLength: 1, secret: true }),
      STRIPE_WEBHOOK_SECRET: t.String({ minLength: 1, secret: true }),
    },
    routes: () =>
      routes(prefix, { tag: 'Payments' }).post(
        '/webhook',
        async ({ body }) => {
          const event = body as StripeEvent
          if (!(await first(event.id))) return { received: true, duplicate: true }
          try {
            await handle(event)
          } catch (error) {
            // let Stripe's retry through
            await forget(event.id).catch(() => {})
            throw error
          }
          return { received: true }
        },
        {
          webhook: verifyWebhook('stripe', () => webhookSecret ?? ''),
          body: t.Object(
            { id: t.String(), type: t.String(), data: t.Object({ object: t.Any() }) },
            { additionalProperties: true },
          ),
          detail: { summary: 'Stripe webhook', hide: true },
        },
      ),
    setup: ({ provide, env }) => {
      secretKey = env.STRIPE_SECRET_KEY
      webhookSecret = env.STRIPE_WEBHOOK_SECRET
      provide(Payments, {
        subscriptions: billing.provider,
        webhookPath: `${prefix}/webhook`,
        async checkout(request: CheckoutRequest): Promise<Checkout> {
          const created = await call<Session>('POST', '/v1/checkout/sessions', {
            mode: 'payment',
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: request.currency.toLowerCase(),
                  unit_amount: request.amount,
                  product_data: { name: request.description ?? request.reference },
                },
              },
            ],
            success_url: request.successUrl,
            cancel_url: request.cancelUrl,
            client_reference_id: request.reference,
            customer_email: request.customerEmail,
          })
          if (!created.url)
            throw new StripeError('Stripe returned no checkout url', 502, undefined, true)
          return { id: created.id, url: created.url }
        },
        async get(id): Promise<Payment | null> {
          try {
            const s = await session(id)
            return {
              id: s.id,
              reference: s.client_reference_id ?? '',
              state: toState(s),
              amount: s.amount_total ?? 0,
              currency: (s.currency ?? '').toUpperCase(),
            }
          } catch (error) {
            if (error instanceof StripeError && error.status === 404) return null
            throw error
          }
        },
        async refund(id, refundOptions): Promise<Refund> {
          const s = await session(id)
          if (s.payment_status !== 'paid' || !s.payment_intent) {
            throw new StripeError(
              `Checkout ${id} has not been paid, so there is nothing to refund`,
              400,
              undefined,
              false,
            )
          }
          const r = await call<{
            id: string
            status?: string | null
            amount: number
            currency: string
          }>('POST', '/v1/refunds', {
            payment_intent: s.payment_intent,
            amount: refundOptions.amount,
          })
          return {
            id: r.id,
            state:
              r.status === 'succeeded'
                ? 'succeeded'
                : r.status === 'failed' || r.status === 'canceled'
                  ? 'failed'
                  : 'pending',
            amount: r.amount,
            currency: r.currency.toUpperCase(),
          }
        },
      })
    },
  })()
}
