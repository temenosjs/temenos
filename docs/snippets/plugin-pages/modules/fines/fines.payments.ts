import { errors, on, PaymentSucceeded, payments, routes, t } from 'temenos'

const fines = new Map([['7', { id: '7', memberId: 'asha', amount: 25_000, paid: false }]])
export const FineError = errors({ NOT_FOUND: [404, 'No such fine'] })
export const fineService = {
  async findOpen(id: string, memberId: string) {
    const fine = fines.get(id)
    if (!fine || fine.paid || fine.memberId !== memberId) throw FineError.NOT_FOUND()
    return fine
  },
  async markPaid(id: string) {
    const fine = fines.get(id)
    if (fine) fine.paid = true
  },
  /** For the tests. */
  async reopen(id: string) {
    const fine = fines.get(id)
    if (fine) fine.paid = false
  },
}

// #region pay
// src/modules/fines/fines.payments.ts
export const finePaymentRoutes = routes('/fines', { errors: FineError }).post(
  '/:id/pay',
  async ({ params, user }) => {
    const fine = await fineService.findOpen(params.id, user.id)
    const { url } = await payments.checkout({
      amount: fine.amount, // 25_000 is 250.00 INR
      currency: 'INR',
      reference: `fine-${fine.id}-${Date.now()}`, // a new one for every try
      description: 'Late fee',
      successUrl: 'https://library.example/fines?paid',
      cancelUrl: 'https://library.example/fines',
    })
    return { url } // send the member to this page
  },
  { params: t.Object({ id: t.String() }) },
)
// #endregion pay

// #region paid
// the provider says the money arrived; the visit to successUrl proves nothing
export const fineListeners = on(PaymentSucceeded, async function markFinePaid({ reference }) {
  const [, fineId] = reference.split('-')
  if (fineId) await fineService.markPaid(fineId)
})
// #endregion paid
