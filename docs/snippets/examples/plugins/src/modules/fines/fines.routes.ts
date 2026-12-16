// #region routes
// src/modules/fines/fines.routes.ts
import { routes, t } from 'temenos'
import { Fine, FineError } from './fines.schema'
import { finesService } from './fines.service'

export const finesRoutes = routes('/fines', { tag: 'Fines', errors: FineError })
  .get('/', ({ user }) => finesService.mine(user.id), { response: t.Array(Fine) })
  .post('/:id/pay', ({ user, params }) => finesService.pay(user.id, params.id), {
    params: t.Object({ id: t.Numeric() }),
    response: t.Object({ url: t.String() }),
  })
// #endregion routes
