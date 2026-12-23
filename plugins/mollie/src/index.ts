import { timingSafeEqual } from 'node:crypto'
import {
  type Checkout,
  type CheckoutRequest,
  cache,
  definePlugin,
  emit,
  HttpException,
  type Payment,
  PaymentFailed,
  PaymentRefunded,
  PaymentSucceeded,
  Payments,
  type Refund,
  routes,
  t,
} from 'temenos'
import { MollieError } from './error'
import { toMinor, toValue } from './money'

export { MollieError } from './error'

export interface MollieOptions {
  /** Where the webhook route is mounted: `POST {prefix}/webhook`. Default `/payments`. */
  prefix?: string
  /** The public address of this app, which Mollie calls: `https://api.example.com`. Default: `APP_URL`. */
  baseUrl?: string
  /** Mollie's API address. Default `https://api.mollie.com`. */
  apiBase?: string
  /** How long a request may take, in milliseconds. Default 30 000. */
  timeout?: number
}

interface Money {
  currency: string
  value: string
}

interface MollieRefund {
  id: string
  status: string
  amount: Money
}

interface MolliePayment {
  id: string
  status: string
  amount: Money
  amountChargedBack?: Money
  paidAt?: string
  metadata?: unknown
  _links?: { checkout?: { href: string } }
  _embedded?: { refunds?: MollieRefund[] }
}

const STATES: Record<string, Payment['state']> = {
  paid: 'paid',
  expired: 'expired',
  canceled: 'cancelled',
  failed: 'cancelled',
}

const REASONS: Record<string, 'failed' | 'expired' | 'cancelled'> = {
  expired: 'expired',
  canceled: 'cancelled',
  failed: 'failed',
}

/** How long a payment's news is remembered as told. Mollie repeats a call for about 26 hours. */
const REMEMBER = 3 * 24 * 3600

const referenceOf = (payment: MolliePayment): string => {
  const { metadata } = payment
  const value =
    metadata && typeof metadata === 'object' && 'temenos_reference' in metadata
      ? metadata.temenos_reference
      : undefined
  return typeof value === 'string' ? value : ''
}

const moneyOf = (payment: MolliePayment) => ({
  reference: referenceOf(payment),
  amount: toMinor(payment.amount.value, payment.amount.currency),
  currency: payment.amount.currency,
})

/**
 * Takes payments with Mollie (hosted page: iDEAL, Bancontact, cards, SEPA and more). Provides the
 * `Payments` contract and mounts `POST /payments/webhook`, which emits `PaymentSucceeded`,
 * `PaymentFailed` and `PaymentRefunded`. Needs `MOLLIE_API_KEY`, `APP_URL` (the public address of
 * this app) and `MOLLIE_WEBHOOK_SECRET`, a long random text you make up. There is nothing to set in
 * Mollie's dashboard: each payment tells Mollie where to call. Mollie is the record of payments;
 * nothing is stored in your database.
 *
 * Things Mollie does differently: its call carries only a payment id and no signature, so the plugin
 * asks Mollie for the payment instead of believing the call, and puts your secret in the address so
 * that nobody else can make it ask. Mollie refuses an address it cannot reach, such as `localhost`.
 * `subscriptions.*` is not offered.
 *
 * @example
 * // src/app.ts
 * import { mollie } from '@temenosjs/mollie'
 *
 * export const app = createApp().use(mollie()).use(fineModule)
 */
export function mollie(options: MollieOptions = {}) {
  const prefix = (options.prefix ?? '/payments').replace(/\/$/, '')
  const base = (options.apiBase ?? 'https://api.mollie.com').replace(/\/$/, '')
  const timeout = options.timeout ?? 30_000
  let apiKey = ''
  let secret = ''
  let webhookUrl = ''

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    })
    const answer = (await response.json().catch(() => ({}))) as {
      title?: string
      detail?: string
      field?: string
    }
    if (!response.ok) {
      throw new MollieError(
        answer.detail ?? `Mollie answered ${response.status}`,
        response.status,
        answer.field ?? answer.title,
        response.status === 429 || response.status >= 500,
      )
    }
    return answer as T
  }

  const path = (id: string) => `/v2/payments/${encodeURIComponent(id)}`

  /** Asks for a payment; `null` for an id Mollie does not know. */
  async function find(id: string, query = ''): Promise<MolliePayment | null> {
    try {
      return await call<MolliePayment>('GET', `${path(id)}${query}`)
    } catch (error) {
      if (error instanceof MollieError && error.status === 404) return null
      throw error
    }
  }

  /** Kept in the app's cache, or in this process while that is down. */
  const told = new Map<string, number>()
  async function once(what: string, tell: () => void): Promise<void> {
    const key = `temenos:mollie:${what}`
    let first: boolean
    try {
      first = (await cache.increment(key, { ttl: REMEMBER })) === 1
    } catch {
      const now = Date.now()
      for (const [k, until] of told) if (until <= now) told.delete(k)
      first = !told.has(key)
      told.set(key, now + REMEMBER * 1000)
    }
    if (!first) return
    try {
      tell()
    } catch (error) {
      told.delete(key)
      await cache.delete(key).catch(() => {})
      throw error // Mollie calls again
    }
  }

  /** Mollie calls with an id whenever anything changed; what is new is worked out here. */
  async function handle(id: string): Promise<void> {
    const payment = await find(id, '?embed=refunds')
    if (!payment || !referenceOf(payment)) return // not made by this app
    const summary = { paymentId: payment.id, ...moneyOf(payment), provider: 'mollie' }
    const refunds = payment._embedded?.refunds ?? []
    const reason = REASONS[payment.status]
    if (reason) await once(`end:${id}`, () => emit(PaymentFailed, { ...summary, reason }))
    if (payment.status === 'paid') {
      // a refund or chargeback of an old payment is a call about a payment that is still "paid":
      // too old to be news, and no longer remembered as told
      const old = Date.now() - Date.parse(payment.paidAt ?? '') > (REMEMBER / 2) * 1000
      if (!old || (refunds.length === 0 && !payment.amountChargedBack)) {
        await once(`paid:${id}`, () => emit(PaymentSucceeded, summary))
      }
    }
    for (const refund of refunds) {
      if (refund.status !== 'refunded') continue
      await once(`refund:${refund.id}`, () =>
        emit(PaymentRefunded, {
          ...summary,
          amount: toMinor(refund.amount.value, refund.amount.currency),
          currency: refund.amount.currency,
        }),
      )
    }
  }

  const genuine = (given: string) => {
    const a = Buffer.from(given)
    const b = Buffer.from(secret)
    return b.length > 0 && a.length === b.length && timingSafeEqual(a, b)
  }

  return definePlugin({
    name: 'mollie',
    temenos: '^1',
    provides: Payments,
    env: {
      MOLLIE_API_KEY: t.String({ minLength: 1, secret: true }),
      MOLLIE_WEBHOOK_SECRET: t.String({ minLength: 16, secret: true }),
    },
    routes: () =>
      routes(prefix, { tag: 'Payments' }).post(
        '/webhook',
        async ({ body, query }) => {
          if (!genuine(query.key ?? '')) {
            throw new HttpException('Invalid webhook key', 401, { code: 'INVALID_SIGNATURE' })
          }
          await handle(body.id)
          return { received: true }
        },
        {
          public: true,
          csrf: false,
          idempotent: false,
          query: t.Object({ key: t.Optional(t.String()) }),
          body: t.Object({ id: t.String({ minLength: 1, maxLength: 100 }) }),
          detail: { summary: 'Mollie webhook', hide: true },
        },
      ),
    setup: ({ provide, env }) => {
      apiKey = env.MOLLIE_API_KEY
      secret = env.MOLLIE_WEBHOOK_SECRET
      const app = options.baseUrl ?? process.env.APP_URL
      if (!app || !URL.canParse(app)) {
        throw new Error(
          'mollie(): set APP_URL to the public address of this app, such as https://api.example.com (or pass baseUrl). Mollie calls it when a payment changes.',
        )
      }
      webhookUrl = `${app.replace(/\/$/, '')}${prefix}/webhook?key=${encodeURIComponent(secret)}`
      provide(Payments, {
        webhookPath: `${prefix}/webhook`,
        async checkout(request: CheckoutRequest): Promise<Checkout> {
          const created = await call<MolliePayment>('POST', '/v2/payments', {
            amount: {
              currency: request.currency,
              value: toValue(request.amount, request.currency),
            },
            description: request.description ?? request.reference,
            redirectUrl: request.successUrl,
            cancelUrl: request.cancelUrl,
            webhookUrl,
            metadata: { temenos_reference: request.reference },
          })
          const url = created._links?.checkout?.href
          if (!url) throw new MollieError('Mollie returned no checkout url', 502, undefined, true)
          return { id: created.id, url }
        },
        async get(id): Promise<Payment | null> {
          const found = await find(id)
          return (
            found && { id: found.id, state: STATES[found.status] ?? 'pending', ...moneyOf(found) }
          )
        },
        async refund(id, { amount }): Promise<Refund> {
          const found = await call<MolliePayment>('GET', path(id))
          if (found.status !== 'paid') {
            throw new MollieError(
              `Payment ${id} has not been paid, so there is nothing to refund`,
              400,
              undefined,
              false,
            )
          }
          const { currency } = found.amount
          const r = await call<MollieRefund>('POST', `${path(id)}/refunds`, {
            // Mollie wants the amount said, also for all of it
            amount: {
              currency,
              value: amount === undefined ? found.amount.value : toValue(amount, currency),
            },
            description: `Refund ${referenceOf(found) || id}`,
          })
          return {
            id: r.id,
            state:
              r.status === 'refunded'
                ? 'succeeded'
                : r.status === 'failed' || r.status === 'canceled'
                  ? 'failed'
                  : 'pending',
            amount: toMinor(r.amount.value, r.amount.currency),
            currency: r.amount.currency,
          }
        },
      })
    },
  })()
}
