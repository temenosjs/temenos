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
  return (amount / units).toFixed(Math.log10(units))
}

/** `'10.50'`, `'USD'` → `1050`. */
export const toMinor = (value: string, currency: string): number =>
  Math.round(Number(value) * unitsOf(currency))
