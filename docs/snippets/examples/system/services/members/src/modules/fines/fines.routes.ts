// services/members/src/modules/fines/fines.routes.ts
import { routes, t } from 'temenos'
import { Fine, FineError } from './fines.schema'
import { fineService } from './fines.service'

export const fineRoutes = routes('/fines', { errors: FineError })
  .get('/', ({ user }) => fineService.listFor(user.id), { response: t.Array(Fine) })
  .post('/:id/pay', ({ user, params }) => fineService.pay(user.id, params.id), {
    params: t.Object({ id: t.String({ format: 'uuid' }) }),
    response: Fine,
  })
