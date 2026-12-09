import { createApp, errors, routes, t } from 'temenos'

export const LoanError = errors({ LIMIT_REACHED: [409, 'You can borrow at most 3 books'] })

// #region app
export const app = createApp({
  docs: { title: 'Library API', version: '1.0.0' }, // UI at /docs, document at /docs/json
}).use(
  routes('/loans', { errors: LoanError, tag: 'Loans' })
    .get('/:id', ({ params }) => ({ id: Number(params.id) }), {
      response: t.Object({ id: t.Number() }),
    })
    .post('/', ({ body }) => body, {
      role: 'admin',
      body: t.Object({ bookId: t.String() }),
    })
    .get('/internal', () => 'x', { detail: { hide: true } }), // not in the reference
)
// #endregion app
