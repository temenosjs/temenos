import {
  type Checkout,
  type CheckoutRequest,
  definePlugin,
  emit,
  type Payment,
  PaymentRefunded,
  PaymentSucceeded,
  Payments,
  type Refund,
  routes,
  t,
  verifyWebhook,
} from 'temenos'
import { PaystackError } from './error'

export { PaystackError } from './error'

export interface PaystackOptions {
  /** Where the webhook route is mounted: `POST {prefix}/webhook`. Default `/payments`. */
  prefix?: string
  /** Paystack's API address. Default `https://api.paystack.co`. */
  apiBase?: string
  /** How long a request may take, in milliseconds. Default 30 000. */
  timeout?: number
}

interface Transaction {
  reference: string
  status: string
  /** In minor units, as here. */
  amount: number
  currency: string
  /** An object, the same as text, or `''` for none. */
  metadata?: unknown
}

interface PaystackEvent {
  event: string
  data: Record<string, unknown>
}

function referenceOf(transaction: Transaction): string {
  let { metadata } = transaction
  if (typeof metadata === 'string' && metadata.startsWith('{')) {
    try {
      metadata = JSON.parse(metadata)
    } catch {
      return ''
    }
  }
  const value =
    metadata && typeof metadata === 'object' && 'temenos_reference' in metadata
      ? metadata.temenos_reference
      : undefined
  return typeof value === 'string' ? value : ''
}

const moneyOf = (transaction: Transaction) => ({
  reference: referenceOf(transaction),
  amount: Number(transaction.amount),
  currency: transaction.currency,
})

const summary = (transaction: Transaction) => ({
  paymentId: transaction.reference,
  ...moneyOf(transaction),
  provider: 'paystack',
})

/** `reversed` was paid, and refunded in full since. */
const PAID = new Set(['success', 'reversed'])

/**
 * Takes payments with Paystack (hosted page: cards, bank transfer, USSD, mobile money). Provides the
 * `Payments` contract and mounts `POST /payments/webhook`, which verifies Paystack's signature and
 * emits `PaymentSucceeded` and `PaymentRefunded`. Keys come from `PAYSTACK_SECRET_KEY` and
 * `PAYSTACK_WEBHOOK_SECRET`, the webhook signing secret (`whsec_...`) that you generate in the
 * dashboard under Developers, API configuration. Paystack is the record of payments; nothing is
 * stored in your database.
 *
 * Things Paystack does differently: it needs the customer's email address, so `customerEmail` is
 * required; the description is shown in your dashboard and not to the customer; and it says nothing
 * when a payment fails or is abandoned, so there is no `PaymentFailed` and the payment stays
 * `pending`. `subscriptions.*` is not offered.
 *
 * @example
 * // src/app.ts
 * import { paystack } from '@temenosjs/paystack'
 *
 * export const app = createApp().use(paystack()).use(fineModule)
 */
export function paystack(options: PaystackOptions = {}) {
  const prefix = (options.prefix ?? '/payments').replace(/\/$/, '')
  const base = (options.apiBase ?? 'https://api.paystack.co').replace(/\/$/, '')
  const timeout = options.timeout ?? 30_000
  let secretKey = ''
  /** Read by the webhook guard on the first delivery: the secret is known only once the plugin starts. */
  let webhookSecret: string | undefined

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secretKey}`,
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    })
    const answer = (await response.json().catch(() => ({}))) as {
      status?: boolean
      message?: string
      code?: string
      data?: T
    }
    if (!response.ok || answer.status !== true) {
      throw new PaystackError(
        answer.message ?? `Paystack answered ${response.status}`,
        response.status,
        answer.code,
        response.status === 429 || response.status >= 500,
      )
    }
    return answer.data as T
  }

  const transaction = (reference: string) =>
    call<Transaction>('GET', `/transaction/verify/${encodeURIComponent(reference)}`)

  async function handle({ event, data }: PaystackEvent): Promise<void> {
    if (event === 'charge.success') {
      const paid = summary(data as unknown as Transaction)
      if (paid.reference) emit(PaymentSucceeded, paid) // else: made elsewhere, not this app's
      return
    }
    if (event !== 'refund.processed') return
    const reference = data.transaction_reference
    if (typeof reference !== 'string') return
    // a refund has only the transaction's reference: ask for the rest
    const refunded = summary(await transaction(reference))
    if (refunded.reference) {
      emit(PaymentRefunded, { ...refunded, amount: Number(data.amount) })
    }
  }

  return definePlugin({
    name: 'paystack',
    temenos: '^1',
    provides: Payments,
    env: {
      PAYSTACK_SECRET_KEY: t.String({ minLength: 1, secret: true }),
      PAYSTACK_WEBHOOK_SECRET: t.String({ minLength: 1, secret: true }),
    },
    routes: () =>
      routes(prefix, { tag: 'Payments' }).post(
        '/webhook',
        async ({ body }) => {
          await handle(body as PaystackEvent)
          return { received: true }
        },
        {
          webhook: verifyWebhook('paystack', () => webhookSecret ?? ''),
          body: t.Object({ event: t.String(), data: t.Any() }, { additionalProperties: true }),
          detail: { summary: 'Paystack webhook', hide: true },
        },
      ),
    setup: ({ provide, env }) => {
      secretKey = env.PAYSTACK_SECRET_KEY
      webhookSecret = env.PAYSTACK_WEBHOOK_SECRET
      provide(Payments, {
        webhookPath: `${prefix}/webhook`,
        async checkout(request: CheckoutRequest): Promise<Checkout> {
          if (!request.customerEmail) {
            throw new PaystackError(
              'Paystack needs the email address of the customer: pass customerEmail to payments.checkout()',
              400,
              'missing_customer_email',
              false,
            )
          }
          const created = await call<{ authorization_url?: string; reference: string }>(
            'POST',
            '/transaction/initialize',
            {
              email: request.customerEmail,
              amount: String(request.amount),
              currency: request.currency,
              callback_url: request.successUrl,
              // Paystack's own reference must be new for every try, so it makes one; ours goes along
              metadata: JSON.stringify({
                temenos_reference: request.reference,
                cancel_action: request.cancelUrl,
                ...(request.description && {
                  custom_fields: [
                    {
                      display_name: 'Description',
                      variable_name: 'description',
                      value: request.description,
                    },
                  ],
                }),
              }),
            },
          )
          if (!created.authorization_url) {
            throw new PaystackError('Paystack returned no checkout url', 502, undefined, true)
          }
          return { id: created.reference, url: created.authorization_url }
        },
        async get(id): Promise<Payment | null> {
          try {
            const found = await transaction(id)
            return {
              id: found.reference,
              state: PAID.has(found.status) ? 'paid' : 'pending',
              ...moneyOf(found),
            }
          } catch (error) {
            if (
              error instanceof PaystackError &&
              (error.status === 404 || (error.status === 400 && /not found/i.test(error.message)))
            ) {
              return null
            }
            throw error
          }
        },
        async refund(id, { amount }): Promise<Refund> {
          const found = await transaction(id)
          if (found.status !== 'success') {
            throw new PaystackError(
              `Transaction ${id} ${found.status === 'reversed' ? 'has been refunded already' : 'has not been paid, so there is nothing to refund'}`,
              400,
              undefined,
              false,
            )
          }
          const r = await call<{
            id: number | string
            status?: string
            amount: number
            currency?: string
          }>('POST', '/refund', { transaction: id, ...(amount !== undefined && { amount }) })
          return {
            id: String(r.id),
            state:
              r.status === 'processed' ? 'succeeded' : r.status === 'failed' ? 'failed' : 'pending',
            amount: Number(r.amount),
            currency: r.currency ?? found.currency,
          }
        },
      })
    },
  })()
}
