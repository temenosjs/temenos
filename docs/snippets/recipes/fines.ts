import { createApp, routes, t } from 'temenos'
import { formatMoney, Money, rupees } from 'temenos/schemas'

// #region money
// Money is whole paise: no 0.1 + 0.2 surprises, and the database column is an integer
const DAILY_FINE = rupees(2.5) // 250
const CAP = rupees(100) // 10000

export const fineRoutes = routes('/fines', { public: true }).get(
  '/quote',
  ({ query }) => {
    const amount = Math.min(query.daysLate * DAILY_FINE, CAP)
    // paise for programs, a label for people
    return { amount, label: formatMoney(amount) }
  },
  {
    query: t.Object({ daysLate: t.Numeric({ minimum: 0, maximum: 365 }) }),
    response: t.Object({ amount: Money(), label: t.String() }),
  },
)
// #endregion money

export const app = createApp().use(fineRoutes)
