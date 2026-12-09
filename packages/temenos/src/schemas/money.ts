import { t } from './t'

type NumberOptions = NonNullable<Parameters<typeof t.Number>[0]>

/**
 * An amount of money as a whole number of paise (1 rupee = 100 paise): never a fraction, never a
 * string. Not negative unless you pass a lower `minimum`.
 *
 * @example
 * import { t } from 'temenos'
 * import { Money } from 'temenos/schemas'
 *
 * const FineInput = t.Object({ amount: Money({ maximum: 100_000 }) })
 */
export function Money(options: NumberOptions = {}) {
  return t.Number({
    minimum: 0,
    description: 'Amount in paise (1 rupee = 100 paise)',
    ...options,
    multipleOf: 1,
  })
}

/**
 * Converts rupees to whole paise without floating point surprises:
 * `rupees(12.5)` is `1250` and `rupees(1.005)` is `101`.
 *
 * @example
 * import { rupees } from 'temenos/schemas'
 *
 * const fine = rupees(2.5) // 250
 */
export function rupees(amount: number): number {
  if (!Number.isFinite(amount)) throw new TypeError(`rupees() needs a finite number, got ${amount}`)
  const paise = Math.round(Math.abs(Number((amount * 100).toPrecision(15))))
  return amount < 0 ? -paise : paise
}

export interface FormatMoneyOptions {
  /** Default `'en-IN'`. */
  locale?: string
  /** ISO currency code. Default `'INR'`. */
  currency?: string
}

const formatters = new Map<string, Intl.NumberFormat>()

/**
 * Formats an amount in the currency's smallest unit for display:
 * `formatMoney(123450)` is `'₹1,234.50'`.
 *
 * @example
 * import { formatMoney } from 'temenos/schemas'
 *
 * formatMoney(123450) // '₹1,234.50'
 * formatMoney(123450, { locale: 'en-US', currency: 'USD' }) // '$1,234.50'
 */
export function formatMoney(minorUnits: number, options: FormatMoneyOptions = {}): string {
  if (!Number.isInteger(minorUnits)) {
    throw new TypeError(
      `formatMoney() needs a whole number of the smallest unit (paise), got ${minorUnits}`,
    )
  }
  const locale = options.locale ?? 'en-IN'
  const currency = options.currency ?? 'INR'
  const key = `${locale}|${currency}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'currency', currency })
    formatters.set(key, formatter)
  }
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2
  return formatter.format(minorUnits / 10 ** digits)
}
