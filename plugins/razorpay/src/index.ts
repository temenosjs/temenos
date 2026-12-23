import {
  type Checkout,
  type CheckoutRequest,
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
import { RazorpayError } from './error'
import { razorpaySubscriptions } from './subscriptions'

export { RazorpayError } from './error'

export interface RazorpayOptions {
  /** Where the webhook route is mounted: `POST {prefix}/webhook`. Default `/payments`. */
  prefix?: string
  /** Razorpay's API address. Default `https://api.razorpay.com`. */
  apiBase?: string
  /** How long a request may take, in milliseconds. Default 30 000. */
  timeout?: number
}

interface PaymentLink {
  id: string
  short_url?: string
  status?: string
  amount: number
  currency: string
  reference_id?: string | null
  payments?: { payment_id: string; status?: string }[] | null
}

interface RazorpayEvent {
  event: string
  payload: {
    subscription?: { entity: { id: string } }
    payment?: { entity: { id: string; amount: number; currency: string } }
    payment_link?: { entity: PaymentLink }
    refund?: {
      entity: { id: string; amount: number; currency: string; payment_id: string; status?: string }
    }
  }
}

const STATES: Record<string, Payment['state']> = {
  paid: 'paid',
  expired: 'expired',
  cancelled: 'cancelled',
}

const summary = (link: PaymentLink) => ({
  paymentId: link.id,
  reference: link.reference_id ?? '',
  amount: link.amount,
  currency: link.currency.toUpperCase(),
  provider: 'razorpay',
})

/**
 * Takes payments with Razorpay Payment Links (hosted page). Provides the `Payments` contract and
 * mounts `POST /payments/webhook`, which verifies Razorpay's signature and turns what it hears into
 * the `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded` events. Keys come from
 * `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. In the Razorpay dashboard
 * send the endpoint these events: `payment_link.paid`, `payment_link.expired`,
 * `payment_link.cancelled` and `refund.processed`. Razorpay is the record of payments; nothing is
 * stored in your database.
 *
 * Things Razorpay does differently: a payment link's `reference_id` must be unique, so start a new
 * checkout for the same thing with a new reference (`fine-7-2`); there is no page to come back to
 * when the customer leaves, so `cancelUrl` is not used; a declined attempt leaves the link open for
 * another try, so `PaymentFailed` is sent only when the link expires or is cancelled.
 *
 * Runs `subscriptions.*` on Razorpay Subscriptions (turn them on in the dashboard first): a plan is
 * made at Razorpay the first time someone subscribes. For `SubscriptionChanged`, `SubscriptionPaid`
 * and `SubscriptionPaymentFailed` also send the endpoint every `subscription.*` event. A Razorpay
 * subscription has an end, so these run for ten years; a cancellation cannot be taken back; cancelling
 * during a trial ends it at once; and a plan paid by UPI or e-mandate cannot be changed.
 *
 * @example
 * // src/app.ts
 * import { razorpay } from '@temenosjs/razorpay'
 *
 * export const app = createApp().use(razorpay()).use(fineModule)
 */
export function razorpay(options: RazorpayOptions = {}) {
  const prefix = (options.prefix ?? '/payments').replace(/\/$/, '')
  const base = (options.apiBase ?? 'https://api.razorpay.com').replace(/\/$/, '')
  const timeout = options.timeout ?? 30_000
  let authorization = ''
  /** Read by the webhook guard on the first delivery: the secret is known only once the plugin starts. */
  let webhookSecret: string | undefined

  async function call<T>(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization,
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    })
    const answer = (await response.json().catch(() => ({}))) as {
      error?: { code?: string; description?: string }
    }
    if (!response.ok) {
      throw new RazorpayError(
        answer.error?.description ?? `Razorpay answered ${response.status}`,
        response.status,
        answer.error?.code,
        response.status === 429 || response.status >= 500,
      )
    }
    return answer as T
  }

  const billing = razorpaySubscriptions(call)

  const link = (id: string) =>
    call<PaymentLink>('GET', `/v1/payment_links/${encodeURIComponent(id)}`)

  async function handle(event: RazorpayEvent): Promise<void> {
    if (event.event.startsWith('subscription.')) {
      const { subscription, payment } = event.payload
      if (subscription) await billing.handle(event.event, subscription.entity.id, payment?.entity)
      return
    }
    const entity = event.payload.payment_link?.entity
    switch (event.event) {
      case 'payment_link.paid':
        if (entity) emit(PaymentSucceeded, summary(entity))
        return
      case 'payment_link.expired':
        if (entity) emit(PaymentFailed, { ...summary(entity), reason: 'expired' })
        return
      case 'payment_link.cancelled':
        if (entity) emit(PaymentFailed, { ...summary(entity), reason: 'cancelled' })
        return
      case 'refund.processed': {
        const refund = event.payload.refund?.entity
        if (!refund) return
        // a refund names its payment, not the link: ask for the link that payment was made on
        const found = await call<{ payment_links?: PaymentLink[] }>(
          'GET',
          `/v1/payment_links?payment_id=${encodeURIComponent(refund.payment_id)}`,
        )
        const paid = found.payment_links?.[0]
        if (!paid) return // not a payment made through a payment link
        emit(PaymentRefunded, {
          ...summary(paid),
          amount: refund.amount,
          currency: refund.currency.toUpperCase(),
        })
      }
    }
  }

  return definePlugin({
    name: 'razorpay',
    temenos: '^1',
    provides: Payments,
    env: {
      RAZORPAY_KEY_ID: t.String({ minLength: 1 }),
      RAZORPAY_KEY_SECRET: t.String({ minLength: 1, secret: true }),
      RAZORPAY_WEBHOOK_SECRET: t.String({ minLength: 1, secret: true }),
    },
    routes: () =>
      routes(prefix, { tag: 'Payments' }).post(
        '/webhook',
        async ({ body }) => {
          // a repeated delivery (same x-razorpay-event-id) is refused by verifyWebhook before this runs
          await handle(body as RazorpayEvent)
          return { received: true }
        },
        {
          webhook: verifyWebhook('razorpay', () => webhookSecret ?? ''),
          body: t.Object({ event: t.String(), payload: t.Any() }, { additionalProperties: true }),
          detail: { summary: 'Razorpay webhook', hide: true },
        },
      ),
    setup: ({ provide, env }) => {
      authorization = `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')}`
      webhookSecret = env.RAZORPAY_WEBHOOK_SECRET
      provide(Payments, {
        subscriptions: billing.provider,
        webhookPath: `${prefix}/webhook`,
        async checkout(request: CheckoutRequest): Promise<Checkout> {
          const created = await call<PaymentLink>('POST', '/v1/payment_links', {
            amount: request.amount,
            currency: request.currency,
            reference_id: request.reference,
            ...(request.description && { description: request.description }),
            ...((request.customerEmail || request.customerPhone) && {
              customer: {
                ...(request.customerEmail && { email: request.customerEmail }),
                ...(request.customerPhone && { contact: request.customerPhone }),
              },
            }),
            callback_url: request.successUrl,
            callback_method: 'get',
          })
          if (!created.short_url) {
            throw new RazorpayError('Razorpay returned no payment link url', 502, undefined, true)
          }
          return { id: created.id, url: created.short_url }
        },
        async get(id): Promise<Payment | null> {
          try {
            const found = await link(id)
            return {
              id: found.id,
              reference: found.reference_id ?? '',
              state: STATES[found.status ?? ''] ?? 'pending',
              amount: found.amount,
              currency: found.currency.toUpperCase(),
            }
          } catch (error) {
            // an unknown id is a 400 "does not exist" (a 404 for a path that cannot exist)
            if (
              error instanceof RazorpayError &&
              (error.status === 404 ||
                (error.status === 400 && /exist|invalid/i.test(error.message)))
            ) {
              return null
            }
            throw error
          }
        },
        async refund(id, refundOptions): Promise<Refund> {
          const found = await link(id)
          const paid = found.payments?.find(
            (p) => p.status === undefined || p.status === 'captured',
          )
          if (found.status !== 'paid' || !paid) {
            throw new RazorpayError(
              `Payment link ${id} has not been paid, so there is nothing to refund`,
              400,
              undefined,
              false,
            )
          }
          const r = await call<{ id: string; status?: string; amount: number; currency: string }>(
            'POST',
            `/v1/payments/${encodeURIComponent(paid.payment_id)}/refund`,
            refundOptions.amount === undefined ? {} : { amount: refundOptions.amount },
          )
          return {
            id: r.id,
            state:
              r.status === 'processed' ? 'succeeded' : r.status === 'failed' ? 'failed' : 'pending',
            amount: r.amount,
            currency: (r.currency ?? found.currency).toUpperCase(),
          }
        },
      })
    },
  })()
}
