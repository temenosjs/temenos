import { NotFoundException, routes, t } from 'temenos'
import { Fine, NewFine, Served } from './fines.schema'
import { finesService, finesTick } from './fines.service'

export const finesRoutes = routes('/fines', { tag: 'Fines' })
  .use(finesTick)
  // login required (the default); POST honours Idempotency-Key with no option
  .post('/', ({ body }) => finesService.create(body.memberId, body.amount), {
    body: NewFine,
    response: Fine,
  })
  .get('/admin', () => ({ ok: true }), { role: 'admin' })
  .get('/me', ({ user }) => ({ id: user.id, role: user.role ?? null }))
  // public routes
  .get(
    '/instance',
    () => ({
      instance: finesService.instance(),
      cron: finesService.cron(),
    }),
    {
      public: true,
      rateLimit: false,
    },
  )
  .get('/served', () => finesService.served(), { public: true, response: Served })
  .get('/limited', () => ({ ok: true }), { public: true, rateLimit: { max: 3, per: '1m' } })
  .get(
    '/:id',
    ({ params }) => {
      if (params.id === 404) throw new NotFoundException(`Fine ${params.id} not found`)
      return { id: params.id, memberId: 'm1', amount: 5 }
    },
    { public: true, params: t.Object({ id: t.Numeric() }), response: Fine },
  )
  .get('/:id/members/:memberId', ({ params }) => params, { public: true })
  .get('/slow/:ms', ({ params }) => finesService.slow(params.ms), {
    public: true,
    params: t.Object({ ms: t.Numeric({ maximum: 10000 }) }),
  })
  .get(
    '/boom',
    () => {
      throw new Error('kaboom')
    },
    { public: true },
  )
