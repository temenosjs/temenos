// #region saga
// services/loans/src/modules/loans/borrow.saga.ts
import { CopyReserved, NoCopyLeft, ReleaseCopy, ReserveCopy } from '@library/contracts'
import { defineSaga, send, t } from 'temenos'
import { members } from '../../clients'
import { loanService } from './loans.service'

// Borrowing touches three services. If a later step fails, the earlier ones are undone.
export const BorrowBook = defineSaga('borrow-book', {
  input: t.Object({ memberId: t.String(), bookId: t.String() }),
  timeout: '1m', // no answer from the catalog in time: undo and tell the member
})
  // 1. ask the members service (a typed HTTP call) whether this member may borrow
  .step('check-member', {
    run: async ({ memberId }, ctx) => {
      const { data, error } = await members.internal.members({ id: memberId }).standing.get()
      if (error?.status === 404) ctx.fail('No such member')
      if (error) throw error // members is down or slow: the step is tried again
      if (!data.canBorrow) ctx.fail(`Unpaid fines: ${data.unpaidFines} cents`)
    },
  })
  // 2. ask the catalog (a command) to take a copy off the shelf, and wait for its answer
  .step('reserve-copy', {
    run: ({ bookId }) => send(ReserveCopy, { bookId }),
    waitFor: CopyReserved,
    failOn: NoCopyLeft,
    undo: ({ bookId }, reserved) => {
      if (reserved) send(ReleaseCopy, { bookId }) // put the copy back
    },
  })
  // 3. record the loan here; emits LoanOpened in the same transaction
  .step('open-loan', {
    run: ({ memberId, bookId }) => loanService.open(memberId, bookId),
  })
// #endregion saga
