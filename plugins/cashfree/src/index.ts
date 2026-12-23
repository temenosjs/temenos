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
import { CashfreeError } from './error'
import { toMajor, toMinor } from './money'

export { CashfreeError } from './error'

export interface CashfreeOptions {
  /** Where the webhook route is mounted: `POST {prefix}/webhook`. Default `/payments`. */
  prefix?: string
  /** Cashfree's API address. Default: by `CASHFREE_ENVIRONMENT`. */
  apiBase?: string
  /** How long a request may take, in milliseconds. Default 30 000. */
  timeout?: number
}

interface PaymentLink {
  link_id: string
  link_url?: string
  link_status?: string
  /** A number in API answers, text in webhooks. */
  link_amount: number | string
  link_currency: string
  link_notes?: Record<string, string> | null
}

interface CashfreeOrder {
  order_id: string
  order_status?: string
  link_id?: string
  order_tags?: Record<string, string> | null
}

interface CashfreeRefund {
  cf_refund_id?: string | number
  refund_id: string
  order_id: string
  refund_amount: number | string
  refund_currency?: string
  refund_status?: string
  refund_note?: string | null
}

interface CashfreeEvent {
  type: string
  data: Record<string, unknown>
}

const HOSTS = {
  live: 'https://api.cashfree.com/pg',
  sandbox: 'https://sandbox.cashfree.com/pg',
}
const API_VERSION = '2025-01-01'

const STATES: Record<string, Payment['state']> = {
  PAID: 'paid',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
}

/** Starts the note of refunds made here, which says which link they belong to. */
const NOTE = 'temenos:'

const moneyOf = (link: PaymentLink) => ({
  reference: link.link_notes?.temenos_reference ?? '',
  amount: toMinor(link.link_amount, link.link_currency),
  currency: link.link_currency,
})

const summary = (link: PaymentLink) => ({
  paymentId: link.link_id,
  ...moneyOf(link),
  provider: 'cashfree',
})

/**
 * Takes payments with Cashfree Payment Links (hosted page: UPI, cards, net banking, wallets).
 * Provides the `Payments` contract and mounts `POST /payments/webhook`, which verifies Cashfree's
 * signature and emits `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`. Keys come from
 * `CASHFREE_CLIENT_ID` and `CASHFREE_CLIENT_SECRET`, which also signs the webhooks;
 * `CASHFREE_ENVIRONMENT` is `live` (the default) or `sandbox`. In the Cashfree dashboard send the
 * endpoint the payment link and refund events, version 2023-08-01 or later. Cashfree is the record
 * of payments; nothing is stored in your database.
 *
 * Things Cashfree does differently: it needs the customer's phone number, so `customerPhone` is
 * required; there is no page to come back to when the customer leaves, so `cancelUrl` is not used; a
 * declined attempt leaves the link open for another try, so `PaymentFailed` is sent only when the
 * link expires or is cancelled; and a refund made in the dashboard may not say which link it belongs
 * to, so make refunds with `payments.refund()` to be sure of `PaymentRefunded`. `subscriptions.*` is
 * not offered.
 *
 * @example
 * // src/app.ts
 * import { cashfree } from '@temenosjs/cashfree'
 *
 * export const app = createApp().use(cashfree()).use(fineModule)
 */
export function cashfree(options: CashfreeOptions = {}) {
  const prefix = (options.prefix ?? '/payments').replace(/\/$/, '')
  const timeout = options.timeout ?? 30_000
  let base = ''
  let clientId = ''
  /** Also the webhook's secret, read by the guard on the first delivery. */
  let clientSecret = ''

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'x-client-id': clientId,
        'x-client-secret': clientSecret,
        'x-api-version': API_VERSION,
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    })
    const answer = (await response.json().catch(() => ({}))) as { message?: string; code?: string }
    if (!response.ok) {
      throw new CashfreeError(
        answer.message ?? `Cashfree answered ${response.status}`,
        response.status,
        answer.code,
        response.status === 429 || response.status >= 500,
      )
    }
    return answer as T
  }

  const path = (id: string) => `/links/${encodeURIComponent(id)}`

  /** Asks for a link; `null` for an id Cashfree does not know. */
  async function find(id: string): Promise<PaymentLink | null> {
    try {
      return await call<PaymentLink>('GET', path(id))
    } catch (error) {
      if (error instanceof CashfreeError && error.status === 404) return null
      throw error
    }
  }

  /** Which link a refund belongs to: in the note of ours, else asked of its order. */
  async function linkOf(refund: CashfreeRefund): Promise<PaymentLink | null> {
    let id = refund.refund_note?.startsWith(NOTE)
      ? refund.refund_note.slice(NOTE.length)
      : undefined
    if (!id) {
      const order = await call<CashfreeOrder>(
        'GET',
        `/orders/${encodeURIComponent(refund.order_id)}`,
      )
      id = order.link_id ?? order.order_tags?.link_id
    }
    return id ? find(id) : null
  }

  async function handle({ type, data }: CashfreeEvent): Promise<void> {
    if (type === 'PAYMENT_LINK_EVENT') {
      const link = data as unknown as PaymentLink
      if (!link.link_notes?.temenos_reference) return // made elsewhere: not this app's
      if (link.link_status === 'PAID') emit(PaymentSucceeded, summary(link))
      if (link.link_status === 'EXPIRED')
        emit(PaymentFailed, { ...summary(link), reason: 'expired' })
      if (link.link_status === 'CANCELLED')
        emit(PaymentFailed, { ...summary(link), reason: 'cancelled' })
      return
    }
    if (type !== 'REFUND_STATUS_WEBHOOK') return
    const refund = data.refund as CashfreeRefund | undefined
    if (refund?.refund_status !== 'SUCCESS') return
    const link = await linkOf(refund)
    if (!link?.link_notes?.temenos_reference) return
    const currency = refund.refund_currency ?? link.link_currency
    emit(PaymentRefunded, {
      ...summary(link),
      amount: toMinor(refund.refund_amount, currency),
      currency,
    })
  }

  return definePlugin({
    name: 'cashfree',
    temenos: '^1',
    provides: Payments,
    env: {
      CASHFREE_CLIENT_ID: t.String({ minLength: 1 }),
      CASHFREE_CLIENT_SECRET: t.String({ minLength: 1, secret: true }),
      CASHFREE_ENVIRONMENT: t.Optional(t.Union([t.Literal('live'), t.Literal('sandbox')])),
    },
    routes: () =>
      routes(prefix, { tag: 'Payments' }).post(
        '/webhook',
        async ({ body }) => {
          await handle(body as CashfreeEvent)
          return { received: true }
        },
        {
          webhook: verifyWebhook('cashfree', () => clientSecret),
          body: t.Object({ type: t.String(), data: t.Any() }, { additionalProperties: true }),
          detail: { summary: 'Cashfree webhook', hide: true },
        },
      ),
    setup: ({ provide, env }) => {
      clientId = env.CASHFREE_CLIENT_ID
      clientSecret = env.CASHFREE_CLIENT_SECRET
      base = (options.apiBase ?? HOSTS[env.CASHFREE_ENVIRONMENT ?? 'live']).replace(/\/$/, '')
      provide(Payments, {
        webhookPath: `${prefix}/webhook`,
        async checkout(request: CheckoutRequest): Promise<Checkout> {
          if (!request.customerPhone) {
            throw new CashfreeError(
              'Cashfree needs the phone number of the customer: pass customerPhone to payments.checkout()',
              400,
              'customer_phone_missing',
              false,
            )
          }
          const created = await call<PaymentLink>('POST', '/links', {
            // must be new for every link and takes fewer characters than a reference: ours is a note
            link_id: crypto.randomUUID(),
            link_amount: toMajor(request.amount, request.currency),
            link_currency: request.currency,
            link_purpose: request.description ?? request.reference,
            customer_details: {
              customer_phone: request.customerPhone,
              ...(request.customerEmail && { customer_email: request.customerEmail }),
            },
            link_partial_payments: false,
            link_notify: { send_sms: false, send_email: false },
            link_notes: { temenos_reference: request.reference },
            link_meta: { return_url: request.successUrl },
          })
          if (!created.link_url) {
            throw new CashfreeError('Cashfree returned no payment link url', 502, undefined, true)
          }
          return { id: created.link_id, url: created.link_url }
        },
        async get(id): Promise<Payment | null> {
          const found = await find(id)
          return (
            found && {
              id: found.link_id,
              state: STATES[found.link_status ?? ''] ?? 'pending',
              ...moneyOf(found),
            }
          )
        },
        async refund(id, { amount }): Promise<Refund> {
          const link = await call<PaymentLink>('GET', path(id))
          const orders =
            link.link_status === 'PAID'
              ? await call<CashfreeOrder[]>('GET', `${path(id)}/orders?status=PAID`)
              : []
          const paid = orders.find((order) => order.order_status === 'PAID')
          if (!paid) {
            throw new CashfreeError(
              `Payment link ${id} has not been paid, so there is nothing to refund`,
              400,
              undefined,
              false,
            )
          }
          const asked = moneyOf(link)
          const r = await call<CashfreeRefund>(
            'POST',
            `/orders/${encodeURIComponent(paid.order_id)}/refunds`,
            {
              refund_amount: toMajor(amount ?? asked.amount, asked.currency),
              refund_id: crypto.randomUUID().replaceAll('-', ''), // letters and digits only
              refund_note: `${NOTE}${id}`,
            },
          )
          return {
            id: r.refund_id,
            state:
              r.refund_status === 'SUCCESS'
                ? 'succeeded'
                : ['FAILED', 'CANCELLED', 'REJECTED'].includes(r.refund_status ?? '')
                  ? 'failed'
                  : 'pending',
            amount: toMinor(r.refund_amount, asked.currency),
            currency: r.refund_currency ?? asked.currency,
          }
        },
      })
    },
  })()
}
