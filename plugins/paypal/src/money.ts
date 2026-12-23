import { PayPalError } from './error'

/** PayPal takes no decimals for these, though two of them have some elsewhere. */
const WHOLE = new Set(['HUF', 'JPY', 'TWD'])

/** How many minor units one unit has: 100 for USD, 1 for JPY. */
function unitsOf(currency: string): number {
  const { maximumFractionDigits = 2 } = new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
  }).resolvedOptions()
  return 10 ** maximumFractionDigits
}

/** `1050`, `'USD'` → `'10.50'`. */
export function toValue(amount: number, currency: string): string {
  const units = unitsOf(currency)
  if (WHOLE.has(currency) && amount % units !== 0) {
    throw new PayPalError(
      `PayPal takes no decimals in ${currency}: ${amount} is not a whole ${currency} amount`,
      400,
      'DECIMALS_NOT_SUPPORTED',
      false,
    )
  }
  return (amount / units).toFixed(WHOLE.has(currency) ? 0 : Math.log10(units))
}

/** `'10.50'`, `'USD'` → `1050`. */
export const toMinor = (value: string, currency: string): number =>
  Math.round(Number(value) * unitsOf(currency))
