import { TemenosConfigError } from '../errors/config-error'
import type { BillingPeriod, BillingPlan, Plan, PlanDefinition } from '../plugins/contracts'
import { isAmount } from './provider'

const PLAN_ID = /^[A-Za-z0-9_-]{1,40}$/
const CURRENCY = /^[A-Z]{3}$/
const PERIODS: readonly BillingPeriod[] = ['week', 'month', 'quarter', 'year']
/** Stripe's limit for a trial is two years. */
const MAX_TRIAL_DAYS = 730

export const isTrial = (days: number) =>
  Number.isSafeInteger(days) && days >= 0 && days <= MAX_TRIAL_DAYS

/**
 * Declares what customers can subscribe to. Prices are per currency, in minor units. The payment
 * plugin makes each plan at the provider the first time someone subscribes to it, so there is
 * nothing to create in a dashboard and no price id to copy between test and live accounts.
 *
 * To change a price, change it here: new subscribers pay the new price, and existing ones keep
 * theirs until you call `subscriptions.change()`.
 *
 * @example
 * import { definePlans } from 'temenos'
 *
 * export const plans = definePlans({
 *   branch: { name: 'Branch', price: { INR: 99_900, USD: 1_200 }, every: 'month', trialDays: 14 },
 *   city: { name: 'City', price: { INR: 999_900, USD: 12_000 }, every: 'year' },
 * })
 */
export function definePlans<const T extends Readonly<Record<string, PlanDefinition>>>(
  definitions: T,
): { readonly [K in keyof T & string]: Plan<K> } {
  const plans: Record<string, Plan> = {}
  for (const [id, plan] of Object.entries(definitions)) {
    const bad = (what: string): never => {
      throw new TemenosConfigError(`definePlans(): plan '${id}': ${what}.`)
    }
    if (!PLAN_ID.test(id)) bad('its key must be 1 to 40 letters, digits, - and _')
    if (typeof plan.name !== 'string' || !plan.name.trim())
      bad('name is empty; customers see it on the payment page')
    const prices = Object.entries(plan.price ?? {})
    if (prices.length === 0) bad('price needs at least one currency, such as { INR: 99_900 }')
    for (const [currency, amount] of prices) {
      if (!CURRENCY.test(currency))
        bad(`'${currency}' is not a three-letter upper-case currency code such as 'INR'`)
      if (!isAmount(amount))
        bad(
          `the ${currency} price must be a whole number of minor units (paise, cents), 1 or more; got ${amount}. A free plan needs no subscription`,
        )
    }
    if (!PERIODS.includes(plan.every))
      bad(`every must be one of ${PERIODS.join(', ')}; got '${plan.every}'`)
    if (plan.trialDays !== undefined && !isTrial(plan.trialDays))
      bad(`trialDays must be a whole number from 0 to ${MAX_TRIAL_DAYS}; got ${plan.trialDays}`)
    plans[id] = Object.freeze({ ...plan, price: Object.freeze({ ...plan.price }), id })
  }
  return Object.freeze(plans) as { readonly [K in keyof T & string]: Plan<K> }
}

/** The plan in one currency. Without one, the only currency it has. */
export function inCurrency(what: string, plan: Plan, currency?: string): BillingPlan {
  const has = Object.keys(plan.price)
  const chosen = currency ?? (has.length === 1 ? has[0] : undefined)
  if (chosen === undefined) {
    throw new TemenosConfigError(
      `${what}(): plan '${plan.id}' has prices in ${has.join(', ')}, so say which: { currency: '${has[0]}' }.`,
    )
  }
  const amount = Object.hasOwn(plan.price, chosen) ? plan.price[chosen] : undefined
  if (amount === undefined) {
    throw new TemenosConfigError(
      `${what}(): plan '${plan.id}' has no price in ${chosen}. It has ${has.join(', ')}.`,
    )
  }
  return { id: plan.id, name: plan.name, amount, currency: chosen, every: plan.every }
}
