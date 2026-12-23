import { PaddleError } from './error'

export type Call = <T>(
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: Record<string, unknown>,
) => Promise<T>

export type TaxMode = 'internal' | 'external' | 'location' | 'account_setting'

export interface CustomData {
  temenos_reference?: string
  temenos_plan?: string
  temenos_success_url?: string
  temenos_cancel_url?: string
}

export interface Transaction {
  id: string
  status: string
  origin?: string
  currency_code: string
  subscription_id?: string | null
  custom_data?: CustomData | null
  checkout?: { url?: string | null } | null
  details?: {
    totals?: { total: string; grand_total: string } | null
    line_items?: { id: string }[]
  } | null
}

/** What the customer pays, tax included, in minor units. */
export const totalOf = (transaction: Transaction): number =>
  Number(transaction.details?.totals?.grand_total ?? 0)

/** Paddle's API, with its answers taken out of `data`. The settings are read on each call. */
export function paddleApi(settings: () => { base: string; apiKey: string; timeout: number }): Call {
  return async <T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> => {
    const { base, apiKey, timeout } = settings()
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'paddle-version': '1',
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    })
    const answer = (await response.json().catch(() => ({}))) as {
      data?: T
      error?: { code?: string; detail?: string }
    }
    if (!response.ok) {
      throw new PaddleError(
        answer.error?.detail ?? `Paddle answered ${response.status}`,
        response.status,
        answer.error?.code,
        response.status === 429 || response.status >= 500,
      )
    }
    return answer.data as T
  }
}

/** The answer, or `null` for an id Paddle does not know. */
export async function orNull<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work
  } catch (error) {
    if (error instanceof PaddleError && error.status === 404) return null
    throw error
  }
}

/** Finds or makes the customer with this email address, so the checkout has it filled in. */
export async function customerFor(call: Call, email: string): Promise<string> {
  const find = async () =>
    (await call<{ id: string }[]>('GET', `/customers?email=${encodeURIComponent(email)}`))[0]?.id
  const found = await find()
  if (found) return found
  try {
    return (await call<{ id: string }>('POST', '/customers', { email })).id
  } catch (error) {
    // two checkouts at the same moment: the other one made it
    const theirs = error instanceof PaddleError && error.status === 409 ? await find() : undefined
    if (theirs) return theirs
    throw error
  }
}

/** The address of the page that opens a transaction's checkout. */
export function checkoutUrl(transaction: Transaction): string {
  const url = transaction.checkout?.url
  if (!url) {
    throw new PaddleError(
      'Paddle returned no checkout url. Set the default payment link in Paddle, under Checkout, Checkout settings.',
      502,
      undefined,
      false,
    )
  }
  return url
}
