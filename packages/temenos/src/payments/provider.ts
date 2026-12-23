import { TemenosConfigError } from '../errors/config-error'
import { Payments, type PaymentsProvider } from '../plugins/contracts'
import { listed } from '../plugins/payments-choice'
import { currentRegistry, getProvider } from '../plugins/registry'

/** Which provider a call means, in an app that has several. */
export interface ProviderChoice {
  /** The plugin's name: `'stripe'`, `'paypal'`. Needed only when the app has more than one. */
  provider?: string
}

export const REFERENCE = /^[A-Za-z0-9_.:-]{1,40}$/

/** A price in minor units: a whole number, 1 or more. */
export const isAmount = (value: number) => Number.isSafeInteger(value) && value >= 1

/** The Payments provider a call means. `what` is the call as written, for the messages. */
export function paymentsProvider(what: string, name?: string): PaymentsProvider {
  const registry = currentRegistry()
  if (!registry) {
    throw new TemenosConfigError(
      `${what}() was called outside a request or job, so there is no app to find the Payments provider in. Call it from a route handler, a service called by one, or a job.`,
    )
  }
  const only = getProvider(registry, Payments)
  if (!only) {
    throw new TemenosConfigError(
      `${what}() needs a Payments provider. Run 'tmn add stripe' (or razorpay, paypal, paddle, mollie, cashfree, paystack), or install one with .use().`,
    )
  }
  // a test's override stands for every provider
  if (name === undefined || registry.overrides.has(Payments.name)) return only
  const installed = registry.providerLists.get(Payments.name) ?? new Map<string, unknown>()
  const named = installed.get(name)
  if (!named) {
    throw new TemenosConfigError(
      `${what}(): this app has no Payments provider '${name}'. Installed: ${listed(installed.keys())}.`,
    )
  }
  return named as PaymentsProvider
}

export function checkUrl(what: string, key: string, value: string): void {
  let url: URL | undefined
  try {
    url = new URL(value)
  } catch {}
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new TemenosConfigError(
      `${what}(): ${key} must be a full http(s) address; got '${value}'.`,
    )
  }
}
