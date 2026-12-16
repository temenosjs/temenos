import { command, createApp, emit, event, handle, on, routes, send, t } from 'temenos'

// #region command
// packages/contracts/src/commands/billing.commands.ts
export const ChargeLateFine = command(
  'billing.charge-late-fine',
  t.Object({ memberId: t.String(), loanId: t.String(), amount: t.Integer() }),
  { owner: 'billing', version: 1 },
)
// #endregion command

export const charged: string[] = []

// #region send
// services/loans: any service may send it; the result is not awaited
export const lateRoutes = routes('/loans').post('/:id/late', ({ params, user }) => {
  send(ChargeLateFine, { memberId: user.id, loanId: params.id, amount: 50 })
  return { loanId: params.id }
})
// #endregion send

// #region handle
// services/billing: its owner, the only service that handles it
export const fineCommands = handle(ChargeLateFine, async function chargeLateFine(cmd) {
  charged.push(`${cmd.memberId}: ${cmd.amount}`) // write the fine here
})
// #endregion handle

// #region versions
// packages/contracts: v1 stays while its consumers move; v2 is the new shape
export const LoanReturnedV1 = event(
  'loans.loan-returned',
  t.Object({ loanId: t.String(), memberId: t.String() }),
  { version: 1 },
)
export const LoanReturned = event(
  'loans.loan-returned',
  t.Object({ loanId: t.String(), borrowerId: t.String(), late: t.Boolean() }),
  {
    version: 2,
    // every emit of v2 also emits v1, made from the same data
    alsoAs: {
      event: LoanReturnedV1,
      map: ({ loanId, borrowerId }) => ({ loanId, memberId: borrowerId }),
    },
  },
)
// #endregion versions

export const returned: string[] = []

export const loans = createApp({ service: { name: 'loans' } })
  .use(lateRoutes)
  .post('/returns', () => {
    emit(LoanReturned, { loanId: 'l-1', borrowerId: 'm1', late: true })
    return 'ok'
  })
export const billing = createApp({ service: { name: 'billing' } }).use(fineCommands)
// a service still on v1, and one already on v2
export const notifications = createApp({ service: { name: 'notifications' } }).use(
  on(LoanReturnedV1, async function thankMember({ memberId }) {
    returned.push(`v1 ${memberId}`)
  }),
)
export const reports = createApp({ service: { name: 'reports' } }).use(
  on(LoanReturned, async function countReturn({ borrowerId, late }) {
    returned.push(`v2 ${borrowerId} late=${late}`)
  }),
)
