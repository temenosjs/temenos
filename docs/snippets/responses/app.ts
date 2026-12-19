import { createApp, t } from 'temenos'

// #region route
const Loan = t.Object({ id: t.Number(), bookId: t.String(), dueAt: t.Date() })

export const app = createApp()
  .post(
    '/loans',
    () => ({ id: 1, bookId: 'b1', dueAt: new Date('2026-01-02T03:04:05Z'), internalNote: 'x' }),
    {
      response: Loan,
    },
  )
  .delete('/loans/:id', () => undefined)
  // #endregion route
  // #region check
  .post(
    '/loans/check',
    ({ body, set }) => {
      set.status = 200
      return { canBorrow: body.memberId !== 'm-blocked' }
    },
    { body: t.Object({ memberId: t.String() }) },
  )
// #endregion check
