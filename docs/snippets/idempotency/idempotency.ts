import { createApp, routes, t } from 'temenos'

let fines = 0

// #region route
export const fineRoutes = routes('/fines')
  // a POST honours `Idempotency-Key` with no option; `idempotent: false` opts out
  .post('/', ({ body }) => ({ id: ++fines, memberId: body.memberId, amount: body.amount }), {
    body: t.Object({ memberId: t.String(), amount: t.Number() }),
  })
  // another method opts in
  .put('/:id/waive', ({ params }) => ({ id: params.id, waived: true }), { idempotent: true })
// #endregion route

export const app = createApp().use(fineRoutes)
export const finesCreated = () => fines
