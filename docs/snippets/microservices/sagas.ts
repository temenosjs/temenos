import { command, createApp, defineSaga, emit, event, handle, send, t } from 'temenos'

// packages/contracts: what the catalog service offers
export const ReserveCopy = command('catalog.reserve-copy', t.Object({ bookId: t.String() }), {
  owner: 'catalog',
  version: 1,
})
export const ReleaseCopy = command('catalog.release-copy', t.Object({ copyId: t.String() }), {
  owner: 'catalog',
  version: 1,
})
export const CopyReserved = event(
  'catalog.copy-reserved',
  t.Object({ bookId: t.String(), copyId: t.String() }),
  { version: 1 },
)
export const CopyUnavailable = event('catalog.copy-unavailable', t.Object({ bookId: t.String() }), {
  version: 1,
})

// services/catalog: reserves a copy, or says there is none
export const released: string[] = []
export const catalog = createApp({ service: { name: 'catalog' } })
  .use(
    handle(ReserveCopy, async function reserveCopy({ bookId }) {
      if (bookId === 'b-gone') emit(CopyUnavailable, { bookId })
      else emit(CopyReserved, { bookId, copyId: `${bookId}-copy-1` })
    }),
  )
  .use(
    handle(ReleaseCopy, async function releaseCopy({ copyId }) {
      released.push(copyId)
    }),
  )

const memberService = {
  async assertInGoodStanding(memberId: string) {
    if (memberId === 'm-fined') throw new Error('the member has unpaid fines')
  },
}
export const loans: string[] = []
const loanService = {
  async open(input: { memberId: string; copyId: string }) {
    loans.push(input.copyId)
    return { loanId: `loan-${input.copyId}` }
  },
  async cancel(loanId: string) {
    loans.splice(loans.indexOf(loanId), 1)
  },
}

// #region saga
// services/loans/src/modules/loans/borrow.saga.ts
export const BorrowSaga = defineSaga('borrow-book', {
  input: t.Object({ memberId: t.String(), bookId: t.String() }),
  timeout: '2m',
})
  .step('check-member', {
    run: ({ memberId }, ctx) =>
      memberService.assertInGoodStanding(memberId).catch((e) => ctx.fail(e.message)),
  })
  .step('reserve-copy', {
    run: ({ bookId }) => send(ReserveCopy, { bookId }),
    waitFor: CopyReserved,
    failOn: CopyUnavailable,
    undo: (_input, copy) => copy && send(ReleaseCopy, { copyId: copy.copyId }),
  })
  .step('open-loan', {
    run: ({ memberId }, ctx) =>
      loanService.open({ memberId, copyId: ctx.results['reserve-copy'].copyId }),
    undo: (_input, loan) => loanService.cancel(loan.loanId),
  })
// #endregion saga

// #region start
// services/loans/src/app.ts
export const loansService = createApp({ service: { name: 'loans' } })
  .use(BorrowSaga)
  .post('/borrow', async ({ body }) => ({ sagaId: await BorrowSaga.start(body) }), {
    body: t.Object({ memberId: t.String(), bookId: t.String() }),
  })
  .get('/borrow/:id', async ({ params }) => {
    const saga = await BorrowSaga.status(params.id)
    return { status: saga?.status, error: saga?.error }
  })
// #endregion start
