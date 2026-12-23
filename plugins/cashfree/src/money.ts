/** How many minor units one unit has: 100 for INR. */
function unitsOf(currency: string): number {
  const { maximumFractionDigits = 2 } = new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
  }).resolvedOptions()
  return 10 ** maximumFractionDigits
}

/** `25050`, `'INR'` → `250.5`, as Cashfree takes amounts. */
export const toMajor = (amount: number, currency: string): number => amount / unitsOf(currency)

/** `250.5` or `'250.50'`, `'INR'` → `25050`. */
export const toMinor = (value: number | string, currency: string): number =>
  Math.round(Number(value) * unitsOf(currency))
