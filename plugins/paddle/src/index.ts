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
import {
  checkoutUrl,
  customerFor,
  orNull,
  paddleApi,
  type TaxMode,
  type Transaction,
  totalOf,
} from './api'
import { PaddleError } from './error'
import { checkoutPage } from './page'
import { paddleSubscriptions } from './subscriptions'

export { PaddleError } from './error'

export interface PaddleOptions {
  /** Where the routes are mounted: `POST {prefix}/webhook`, `GET {prefix}/checkout`. Default `/payments`. */
  prefix?: string
  /**
   * What Paddle taxes: a name from its list, such as `'saas'` or `'ebooks'`. All but `'standard'`
   * must be allowed for your account first. Default `'standard'`.
   */
  taxCategory?: string
  /**
   * Whether prices include tax. `'internal'` (default): the customer pays the amount you gave, and
   * the tax comes out of it. `'external'`: tax is added on top. `'location'`: as is usual where the
   * customer lives. `'account_setting'`: as set in Paddle.
   */
  taxMode?: 'internal' | 'external' | 'location' | 'account_setting'
  /** A page of your own that loads Paddle.js, instead of the default payment link set in Paddle. */
  checkoutPage?: string
  /** Paddle's API address. Default: the sandbox for a sandbox key (`pdl_sdbx_...`), else live. */
  apiBase?: string
  /** How long a request may take, in milliseconds. Default 30 000. */
  timeout?: number
}

interface Adjustment {
  id: string
  action: string
  status: string
  transaction_id: string
  currency_code: string
  totals: { total: string }
}

interface PaddleEvent {
  event_type: string
  data: Record<string, unknown>
}

const STATES: Record<string, Payment['state']> = {
  paid: 'paid',
  completed: 'paid',
  canceled: 'cancelled',
}

const TRANSACTION = /^txn_[a-z0-9]{1,60}$/

/** How long a refund is remembered as told. Paddle repeats an event for up to three days. */
const REMEMBER = 4 * 24 * 3600

const summary = (transaction: Transaction) => ({
  paymentId: transaction.id,
  reference: transaction.custom_data?.temenos_reference ?? '',
  amount: totalOf(transaction),
  currency: transaction.currency_code,
  provider: 'paddle',
})

/** Whether it belongs to a subscription, also before Paddle has made that. */
const recurring = (transaction: Transaction) =>
  Boolean(transaction.subscription_id || transaction.custom_data?.temenos_plan)

/**
 * Takes payments and runs subscriptions with Paddle Billing. Paddle is the merchant of record: it
 * sells to your customer, and works out and pays the sales tax and VAT. Provides the `Payments`
 * contract with `subscriptions.*`, and mounts `POST /payments/webhook`, which verifies Paddle's
 * signature and emits the payment and subscription events. Keys come from `PADDLE_API_KEY`,
 * `PADDLE_CLIENT_TOKEN` and `PADDLE_WEBHOOK_SECRET`; a sandbox key uses Paddle's sandbox. Paddle is
 * the record of payments; nothing is stored in your database.
 *
 * Paddle's checkout opens on a page of your own site. The plugin has that page: it mounts
 * `GET /payments/checkout`. Set `https://your-app/payments/checkout` as the default payment link in
 * Paddle, and have the domain approved there.
 *
 * Send the webhook these events: `transaction.completed`, `transaction.canceled`,
 * `transaction.payment_failed`, `adjustment.created`, `adjustment.updated` and every
 * `subscription.*` event.
 *
 * Things Paddle does differently: a payment nobody finishes stays open, so `PaymentFailed` is sent
 * only when it is cancelled in Paddle; Paddle reviews most refunds, so `payments.refund()` answers
 * `pending` and `PaymentRefunded` follows once it is approved; and it does not say when it tries a
 * declined renewal again, so `retryAt` is `null`.
 *
 * @example
 * // src/app.ts
 * import { paddle } from '@temenosjs/paddle'
 *
 * export const app = createApp().use(paddle({ taxCategory: 'saas' })).use(fineModule)
 */
export function paddle(options: PaddleOptions = {}) {
  const prefix = (options.prefix ?? '/payments').replace(/\/$/, '')
  const taxMode: TaxMode = options.taxMode ?? 'internal'
  const taxCategory = options.taxCategory ?? 'standard'
  const page = options.checkoutPage
  const settings = { base: '', apiKey: '', timeout: options.timeout ?? 30_000 }
  let clientToken = ''
  /** Read by the webhook guard on the first delivery: the secret is known only once the plugin starts. */
  let webhookSecret: string | undefined

  const call = paddleApi(() => settings)
  const billing = paddleSubscriptions(call, { taxMode, taxCategory, ...(page && { page }) })

  const transaction = (id: string) =>
    call<Transaction>('GET', `/transactions/${encodeURIComponent(id)}`)

  /** An approved refund is told once, though Paddle may send several events about it. */
  const told = new Map<string, number>()
  async function once(id: string, tell: () => void): Promise<void> {
    const key = `temenos:paddle:refund:${id}`
    let first: boolean
    try {
      first = (await cache.increment(key, { ttl: REMEMBER })) === 1
    } catch {
      // no shared counter: this process's memory still catches a repeat to the same instance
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
      throw error // Paddle sends it again
    }
  }

  async function handle({ event_type, data }: PaddleEvent): Promise<void> {
    if (event_type.startsWith('subscription.')) return billing.changed(String(data.id))
    const about = data as unknown as Transaction
    switch (event_type) {
      case 'transaction.completed': {
        if (!recurring(about)) {
          const paid = summary(about)
          if (paid.reference) emit(PaymentSucceeded, paid) // else: made elsewhere
          return
        }
        // the first payment may be told before the subscription it starts exists
        const id = about.subscription_id ?? (await transaction(about.id)).subscription_id
        if (!id) throw new PaddleError('The subscription is not there yet', 503, undefined, true)
        return billing.charged(id, about, true)
      }
      case 'transaction.payment_failed':
        if (about.subscription_id) await billing.charged(about.subscription_id, about, false)
        return
      case 'transaction.canceled': {
        const ended = summary(about)
        if (ended.reference && !recurring(about)) {
          emit(PaymentFailed, { ...ended, reason: 'cancelled' })
        }
        return
      }
      case 'adjustment.created':
      case 'adjustment.updated': {
        const refund = data as unknown as Adjustment
        if (refund.action !== 'refund' || refund.status !== 'approved') return
        const of = await transaction(refund.transaction_id)
        const refunded = summary(of)
        if (!refunded.reference || recurring(of)) return
        await once(refund.id, () =>
          emit(PaymentRefunded, {
            ...refunded,
            amount: Number(refund.totals.total),
            currency: refund.currency_code,
          }),
        )
      }
    }
  }

  return definePlugin({
    name: 'paddle',
    temenos: '^1',
    provides: Payments,
    env: {
      PADDLE_API_KEY: t.String({ minLength: 1, secret: true }),
      PADDLE_CLIENT_TOKEN: t.String({ minLength: 1 }),
      PADDLE_WEBHOOK_SECRET: t.String({ minLength: 1, secret: true }),
    },
    routes: () =>
      routes(prefix, { tag: 'Payments' })
        .get(
          '/checkout',
          async ({ query }) => {
            const id = query._ptxn
            const found = await orNull(transaction(id))
            const urls = found?.custom_data
            // someone who comes back to a paid checkout has nothing to do here
            if (found && STATES[found.status] === 'paid' && urls?.temenos_success_url) {
              return Response.redirect(urls.temenos_success_url, 303)
            }
            return checkoutPage({
              clientToken,
              sandbox: clientToken.startsWith('test_'),
              transactionId: id,
              ...(urls?.temenos_success_url && { successUrl: urls.temenos_success_url }),
              ...(urls?.temenos_cancel_url && { cancelUrl: urls.temenos_cancel_url }),
            })
          },
          {
            public: true,
            query: t.Object({ _ptxn: t.String({ pattern: TRANSACTION.source }) }),
            detail: { summary: 'Paddle checkout page', hide: true },
          },
        )
        .post(
          '/webhook',
          async ({ body }) => {
            await handle(body as PaddleEvent)
            return { received: true }
          },
          {
            webhook: verifyWebhook('paddle', () => webhookSecret ?? ''),
            body: t.Object(
              { event_type: t.String(), data: t.Any() },
              { additionalProperties: true },
            ),
            detail: { summary: 'Paddle webhook', hide: true },
          },
        ),
    setup: ({ provide, env }) => {
      settings.apiKey = env.PADDLE_API_KEY
      settings.base = (
        options.apiBase ??
        (env.PADDLE_API_KEY.startsWith('pdl_sdbx_')
          ? 'https://sandbox-api.paddle.com'
          : 'https://api.paddle.com')
      ).replace(/\/$/, '')
      clientToken = env.PADDLE_CLIENT_TOKEN
      webhookSecret = env.PADDLE_WEBHOOK_SECRET
      provide(Payments, {
        subscriptions: billing.provider,
        webhookPath: `${prefix}/webhook`,
        async checkout(request: CheckoutRequest): Promise<Checkout> {
          const name = request.description ?? request.reference
          const customer = request.customerEmail && (await customerFor(call, request.customerEmail))
          const made = await call<Transaction>('POST', '/transactions', {
            items: [
              {
                quantity: 1,
                price: {
                  description: name,
                  name,
                  unit_price: {
                    amount: String(request.amount),
                    currency_code: request.currency,
                  },
                  tax_mode: taxMode,
                  quantity: { minimum: 1, maximum: 1 },
                  product: { name, tax_category: taxCategory },
                },
              },
            ],
            currency_code: request.currency,
            ...(customer && { customer_id: customer }),
            custom_data: {
              temenos_reference: request.reference,
              temenos_success_url: request.successUrl,
              temenos_cancel_url: request.cancelUrl,
            },
            ...(page && { checkout: { url: page } }),
          })
          return { id: made.id, url: checkoutUrl(made) }
        },
        async get(id): Promise<Payment | null> {
          const found = await orNull(transaction(id))
          if (!found) return null
          const { paymentId, reference, amount, currency } = summary(found)
          return {
            id: paymentId,
            reference,
            state: STATES[found.status] ?? 'pending',
            amount,
            currency,
          }
        },
        async refund(id, { amount }): Promise<Refund> {
          const found = await transaction(id)
          const item = found.details?.line_items?.[0]
          if (found.status !== 'completed' || !item) {
            throw new PaddleError(
              found.status === 'paid'
                ? `Paddle is still completing transaction ${id}: refund it in a minute`
                : `Transaction ${id} has not been paid, so there is nothing to refund`,
              400,
              undefined,
              found.status === 'paid',
            )
          }
          const made = await call<Adjustment>('POST', '/adjustments', {
            action: 'refund',
            transaction_id: id,
            reason: 'Refunded by the seller',
            ...(amount === undefined
              ? { type: 'full' }
              : {
                  type: 'partial',
                  items: [{ item_id: item.id, type: 'partial', amount: String(amount) }],
                }),
          })
          return {
            id: made.id,
            state:
              made.status === 'approved'
                ? 'succeeded'
                : made.status === 'pending_approval'
                  ? 'pending'
                  : 'failed',
            amount: Number(made.totals.total),
            currency: made.currency_code,
          }
        },
      })
    },
  })()
}
