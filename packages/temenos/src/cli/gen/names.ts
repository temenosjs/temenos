/** The words of a name written as `send-reminder`, `loan.created`, `sendReminder` or `SEND_REMINDER`. */
export function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase())
}

const capital = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/** `send-reminder` → `sendReminder` */
export const camel = (name: string): string =>
  words(name)
    .map((w, i) => (i === 0 ? w : capital(w)))
    .join('')

/** `loan.created` → `LoanCreated` */
export const pascal = (name: string): string => words(name).map(capital).join('')

/** `loan-fines` → `loan_fines` */
export const snake = (name: string): string => words(name).join('_')

/** `loan-fines` → `Loan fines` */
export const title = (name: string): string => capital(words(name).join(' '))
