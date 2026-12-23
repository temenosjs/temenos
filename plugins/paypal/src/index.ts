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
import { PayPalError } from './error'
import { toMinor, toValue } from './money'

export { PayPalError } from './error'

export interface PayPalOptions {
  /** Where the webhook route is mounted: `POST {prefix}/webhook`. Default `/payments`. */
  prefix?: string
  /** PayPal's API address. Default: by `PAYPAL_ENVIRONMENT`. */
  apiBase?: string
  /** How long a request may take, in milliseconds. Default 30 000. */
  timeout?: number
}

interface Money {
  currency_code: string
  value: string
}

interface Capture {
  id: string
  status?: string
  supplementary_data?: { related_ids?: { order_id?: string } }
}

interface Order {
  id: string
  status?: string
  links?: { rel: string; href: string }[]
  purchase_units?: {
    reference_id?: string
    custom_id?: string
    amount?: Money
    payments?: { captures?: Capture[] }
  }[]
}

interface PayPalEvent {
  event_type: string
  resource: Record<string, unknown>
}

const HOSTS = {
  live: 'https://api-m.paypal.com',
  sandbox: 'https://api-m.sandbox.paypal.com',
}

/** Marks our orders, so those of another app on the same PayPal account are left alone. */
const OURS = 'temenos'

const PAID = new Set(['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'])
const REFUSED = new Set(['DECLINED', 'FAILED'])

const captureOf = (order: Order) => order.purchase_units?.[0]?.payments?.captures?.[0]

function stateOf(order: Order): Payment['state'] {
  const capture = captureOf(order)?.status ?? ''
  if (PAID.has(capture)) return 'paid'
  return order.status === 'VOIDED' || REFUSED.has(capture) ? 'cancelled' : 'pending'
}

function moneyOf(order: Order) {
  const unit = order.purchase_units?.[0]
  const currency = unit?.amount?.currency_code ?? ''
  return {
    reference: unit?.custom_id ?? '',
    amount: unit?.amount ? toMinor(unit.amount.value, currency) : 0,
    currency,
  }
}

const summary = (order: Order) => ({
  paymentId: order.id,
  ...moneyOf(order),
  provider: 'paypal',
})

/**
 * Takes payments with PayPal (the customer pays on PayPal's page, with a PayPal account or a card).
 * Provides the `Payments` contract and mounts `POST /payments/webhook`, which verifies PayPal's
 * signature, collects a payment the customer approved, and emits `PaymentSucceeded`, `PaymentFailed`
 * and `PaymentRefunded`. Keys come from `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET` and
 * `PAYPAL_WEBHOOK_ID` (the id PayPal shows for the webhook); `PAYPAL_ENVIRONMENT` is `live` (the
 * default) or `sandbox`. Send the webhook these events: `CHECKOUT.ORDER.APPROVED`,
 * `CHECKOUT.PAYMENT-APPROVAL.REVERSED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DECLINED` and
 * `PAYMENT.CAPTURE.REFUNDED`. PayPal is the record of payments; nothing is stored in your database.
 *
 * Things PayPal does differently: the customer only approves the payment on PayPal's page, and the
 * money is collected when the webhook says so, so without the webhook nobody is charged. An order
 * nobody pays is forgotten without a word: there is no `PaymentFailed`, and `payments.get()` then
 * answers `null`. PayPal's subscriptions do not fit `subscriptions.*` and are not offered.
 *
 * @example
 * // src/app.ts
 * import { paypal } from '@temenosjs/paypal'
 *
 * export const app = createApp().use(paypal()).use(fineModule)
 */
export function paypal(options: PayPalOptions = {}) {
  const prefix = (options.prefix ?? '/payments').replace(/\/$/, '')
  const timeout = options.timeout ?? 30_000
  let base = ''
  let credentials = ''
  /** Read by the webhook guard on the first delivery: the id is known only once the plugin starts. */
  let webhookId: string | undefined
  let token: Promise<{ value: string; until: number }> | undefined

  async function request<T>(path: string, init: RequestInit): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeout),
    })
    const answer = (await response.json().catch(() => ({}))) as {
      name?: string
      message?: string
      error?: string
      error_description?: string
      details?: { issue?: string; description?: string }[]
    }
    if (!response.ok) {
      const detail = answer.details?.[0]
      throw new PayPalError(
        detail?.description ??
          answer.message ??
          answer.error_description ??
          `PayPal answered ${response.status}`,
        response.status,
        detail?.issue ?? answer.name ?? answer.error,
        response.status === 429 || response.status >= 500,
      )
    }
    return answer as T
  }

  /** One access token for the process, asked for again shortly before it ends. */
  async function accessToken(): Promise<string> {
    const held = await token?.catch(() => undefined)
    if (held && held.until > Date.now()) return held.value
    const asked = request<{ access_token: string; expires_in: number }>('/v1/oauth2/token', {
      method: 'POST',
      headers: {
        authorization: `Basic ${credentials}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    }).then((t) => ({ value: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 }))
    token = asked
    return (await asked).value
  }

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
    requestId?: string,
  ): Promise<T> {
    const send = async () =>
      request<T>(path, {
        method,
        headers: {
          authorization: `Bearer ${await accessToken()}`,
          'content-type': 'application/json',
          prefer: 'return=representation',
          ...(requestId && { 'paypal-request-id': requestId }),
        },
        ...(body && { body: JSON.stringify(body) }),
      })
    try {
      return await send()
    } catch (error) {
      if (!(error instanceof PayPalError && error.status === 401)) throw error
      token = undefined // taken back before its time: once more with a new one
      return send()
    }
  }

  const order = (id: string) => call<Order>('GET', `/v2/checkout/orders/${encodeURIComponent(id)}`)

  /** The order as PayPal has it now, when this app made it. */
  async function ourOrder(id: unknown): Promise<Order | undefined> {
    if (typeof id !== 'string') return undefined
    const found = await order(id)
    return found.purchase_units?.[0]?.reference_id === OURS ? found : undefined
  }

  /** Collects the money of an order the customer approved. */
  async function collect(approved: Order): Promise<void> {
    if (approved.status !== 'APPROVED') return // collected already
    try {
      await call(
        'POST',
        `/v2/checkout/orders/${encodeURIComponent(approved.id)}/capture`,
        {},
        `temenos-capture-${approved.id}`,
      )
    } catch (error) {
      if (!(error instanceof PayPalError) || error.status !== 422) throw error
      if (error.code === 'ORDER_ALREADY_CAPTURED') return
      // the card or bank behind the PayPal account refused; no capture was made, so no event comes
      emit(PaymentFailed, { ...summary(approved), reason: 'failed' })
    }
  }

  const orderOf = (capture: Capture) => ourOrder(capture.supplementary_data?.related_ids?.order_id)

  async function handle({ event_type, resource }: PayPalEvent): Promise<void> {
    switch (event_type) {
      case 'CHECKOUT.ORDER.APPROVED': {
        const approved = await ourOrder(resource.id)
        if (approved) await collect(approved)
        return
      }
      case 'CHECKOUT.PAYMENT-APPROVAL.REVERSED': {
        const reversed = await ourOrder(resource.order_id)
        if (reversed) emit(PaymentFailed, { ...summary(reversed), reason: 'expired' })
        return
      }
      case 'PAYMENT.CAPTURE.COMPLETED': {
        const paid = await orderOf(resource as unknown as Capture)
        // the order as PayPal has it now decides, not the event: its money must be collected
        if (paid && stateOf(paid) === 'paid') emit(PaymentSucceeded, summary(paid))
        return
      }
      // PayPal's list of events says DECLINED, its older pages DENIED
      case 'PAYMENT.CAPTURE.DECLINED':
      case 'PAYMENT.CAPTURE.DENIED': {
        const refused = await orderOf(resource as unknown as Capture)
        if (refused) emit(PaymentFailed, { ...summary(refused), reason: 'failed' })
        return
      }
      case 'PAYMENT.CAPTURE.REFUNDED': {
        const refund = resource as { amount?: Money; links?: { rel: string; href: string }[] }
        // a refund names its capture, and the capture its order
        const up = refund.links?.find((link) => link.rel === 'up')?.href
        const captureId = up?.match(/\/captures\/([A-Za-z0-9]+)/)?.[1]
        if (!captureId || !refund.amount) return
        const refunded = await orderOf(
          await call<Capture>('GET', `/v2/payments/captures/${captureId}`),
        )
        if (!refunded) return
        const { currency_code, value } = refund.amount
        emit(PaymentRefunded, {
          ...summary(refunded),
          amount: toMinor(value, currency_code),
          currency: currency_code,
        })
      }
    }
  }

  return definePlugin({
    name: 'paypal',
    temenos: '^1',
    provides: Payments,
    env: {
      PAYPAL_CLIENT_ID: t.String({ minLength: 1 }),
      PAYPAL_CLIENT_SECRET: t.String({ minLength: 1, secret: true }),
      PAYPAL_WEBHOOK_ID: t.String({ minLength: 1 }),
      PAYPAL_ENVIRONMENT: t.Optional(t.Union([t.Literal('live'), t.Literal('sandbox')])),
    },
    routes: () =>
      routes(prefix, { tag: 'Payments' }).post(
        '/webhook',
        async ({ body }) => {
          // a repeated delivery (same transmission id) is refused by verifyWebhook before this runs
          await handle(body as PayPalEvent)
          return { received: true }
        },
        {
          webhook: verifyWebhook('paypal', () => webhookId ?? ''),
          body: t.Object(
            { event_type: t.String(), resource: t.Any() },
            { additionalProperties: true },
          ),
          detail: { summary: 'PayPal webhook', hide: true },
        },
      ),
    setup: ({ provide, env }) => {
      credentials = Buffer.from(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`).toString(
        'base64',
      )
      webhookId = env.PAYPAL_WEBHOOK_ID
      base = (options.apiBase ?? HOSTS[env.PAYPAL_ENVIRONMENT ?? 'live']).replace(/\/$/, '')
      provide(Payments, {
        webhookPath: `${prefix}/webhook`,
        async checkout(asked: CheckoutRequest): Promise<Checkout> {
          const created = await call<Order>(
            'POST',
            '/v2/checkout/orders',
            {
              intent: 'CAPTURE',
              purchase_units: [
                {
                  reference_id: OURS,
                  custom_id: asked.reference,
                  // PayPal's limit is 127 characters
                  ...(asked.description && { description: asked.description.slice(0, 127) }),
                  amount: {
                    currency_code: asked.currency,
                    value: toValue(asked.amount, asked.currency),
                  },
                },
              ],
              payment_source: {
                paypal: {
                  ...(asked.customerEmail && { email_address: asked.customerEmail }),
                  experience_context: {
                    return_url: asked.successUrl,
                    cancel_url: asked.cancelUrl,
                    user_action: 'PAY_NOW',
                    shipping_preference: 'NO_SHIPPING',
                  },
                },
              },
            },
            crypto.randomUUID(), // PayPal wants one when the payment source is named
          )
          const url = created.links?.find((l) => l.rel === 'payer-action' || l.rel === 'approve')
          if (!url) throw new PayPalError('PayPal returned no checkout url', 502, undefined, true)
          return { id: created.id, url: url.href }
        },
        async get(id): Promise<Payment | null> {
          try {
            const found = await order(id)
            return { id: found.id, state: stateOf(found), ...moneyOf(found) }
          } catch (error) {
            if (error instanceof PayPalError && error.status === 404) return null
            throw error
          }
        },
        async refund(id, { amount }): Promise<Refund> {
          const found = await order(id)
          const capture = captureOf(found)
          if (!capture || !PAID.has(capture.status ?? '')) {
            throw new PayPalError(
              `Order ${id} has not been paid, so there is nothing to refund`,
              400,
              undefined,
              false,
            )
          }
          const asked = moneyOf(found)
          const r = await call<{ id: string; status?: string; amount?: Money }>(
            'POST',
            `/v2/payments/captures/${encodeURIComponent(capture.id)}/refund`,
            amount === undefined
              ? {}
              : {
                  amount: {
                    currency_code: asked.currency,
                    value: toValue(amount, asked.currency),
                  },
                },
            crypto.randomUUID(),
          )
          return {
            id: r.id,
            state:
              r.status === 'COMPLETED'
                ? 'succeeded'
                : r.status === 'PENDING'
                  ? 'pending'
                  : 'failed',
            amount: r.amount
              ? toMinor(r.amount.value, r.amount.currency_code)
              : (amount ?? asked.amount),
            currency: r.amount?.currency_code ?? asked.currency,
          }
        },
      })
    },
  })()
}
