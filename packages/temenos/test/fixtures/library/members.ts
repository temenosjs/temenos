import { routes, t } from '../../../src'
import { Email, IdParam, Phone } from '../../../src/schemas'

export const memberRoutes = routes('/members', { tag: 'Members' })
  .post(
    '/',
    ({ body }) => ({
      id: 'm-1',
      name: body.name,
      email: body.email,
      phone: body.phone,
      joinedAt: new Date('2026-01-02T03:04:05Z'),
      internalNote: 'never leaves the server',
    }),
    {
      body: t.Object({
        name: t.String({ minLength: 1 }),
        email: Email(),
        phone: Phone({ country: 'IN' }),
      }),
      response: t.Object({
        id: t.String(),
        name: t.String(),
        email: t.String(),
        phone: t.String(),
        joinedAt: t.Date(),
      }),
      role: 'librarian',
    },
  )
  .get('/:id', ({ params }) => ({ id: params.id }), {
    params: IdParam,
    response: t.Object({ id: t.String() }),
  })
