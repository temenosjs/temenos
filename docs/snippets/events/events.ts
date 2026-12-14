import { drizzle, outboxTable } from '@temenosjs/drizzle'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { createApp, database, emit, event, on, routes, t, transaction } from 'temenos'

export const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
)
export const db = database(drizzleClient({ client }))
export const outboxEvents = outboxTable('guide_outbox')

// #region event
// loan.schema.ts: an event is a name and the shape of its data (JSON: dates are ISO strings)
export const LoanCreated = event(
  'loan.created',
  t.Object({ loanId: t.String(), dueOn: t.String() }),
)
// #endregion event

export const notified: string[] = []

// #region listener
// loan.listeners.ts: add it with .use(); name the function so a retry skips finished listeners
export const loanListeners = on(LoanCreated, async function notifyMember({ loanId }) {
  notified.push(loanId)
})
// #endregion listener

// #region emit
// loan.service.ts: the event is stored with the loan and delivered after the commit
export const loanService = {
  borrow: (bookId: number) =>
    transaction(async () => {
      const loanId = `loan-${bookId}`
      emit(LoanCreated, { loanId, dueOn: '2026-12-25' })
      return { loanId }
    }),
}

export const loanRoutes = routes('/loans').post(
  '/',
  ({ body }) => loanService.borrow(body.bookId),
  {
    body: t.Object({ bookId: t.Number() }),
  },
)

export const app = createApp()
  .use(drizzle(db, { outbox: outboxEvents }))
  .use(loanListeners)
  .use(loanRoutes)
// #endregion emit
