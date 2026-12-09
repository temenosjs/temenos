import { createApp, t } from 'temenos'
import {
  DateRange,
  Email,
  formatMoney,
  Money,
  Pagination,
  Phone,
  paginated,
  rupees,
} from 'temenos/schemas'

// #region input
export const MemberInput = t.Object({
  name: t.String({ minLength: 1 }),
  email: Email(),
  phone: Phone({ country: 'IN' }),
})
// #endregion input

// #region money
export const FineInput = t.Object({ amount: Money() })

export const lateFee = rupees(2.5) // 250 paise
export const label = formatMoney(lateFee) // '₹2.50'
// #endregion money

// #region routes
export const app = createApp()
  .post('/members', ({ body }) => body, { body: MemberInput })
  .get('/loans', ({ query }) => query, { query: Pagination })
  .get('/fines', ({ query }) => query, { query: DateRange })

export const BookPage = paginated(t.Object({ id: t.String(), title: t.String() }))
// #endregion routes
