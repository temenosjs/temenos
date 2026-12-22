import { currentEvent, http, on } from 'temenos'
import { LoanCreated } from './events'

// #region current-event
export const chargeDeposit = on(LoanCreated, async function chargeDeposit({ loanId }) {
  await http.post('https://bank.example.com/charges', {
    json: { reference: loanId, amount: 20_000 },
    headers: { 'idempotency-key': currentEvent()?.id ?? loanId }, // the same on a retry
  })
})
// #endregion current-event
