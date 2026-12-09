import { routes, sms, t } from '../../../src'
import { Pagination, paginated } from '../../../src/schemas'
import { LoanError } from './errors'

const Loan = t.Object({ id: t.String(), bookId: t.String() })

export const loanRoutes = routes('/loans', { errors: LoanError, tag: 'Loans' })
  .get(
    '/',
    ({ query }) => ({
      data: [{ id: 'l-1', bookId: 'book-2' }],
      meta: { page: query.page, limit: query.limit, total: 1, totalPages: 1 },
    }),
    { query: Pagination, response: paginated(Loan) },
  )
  .post(
    '/',
    async ({ body, user }) => {
      if (body.bookId === 'book-1') throw LoanError.ALREADY_BORROWED()
      if (body.bookId === 'book-9') throw LoanError.LIMIT_REACHED()
      await sms.send({ to: '+919876543210', template: 'loan-created', variables: { by: user.id } })
      return { id: 'l-2', bookId: body.bookId }
    },
    { body: t.Object({ bookId: t.String({ minLength: 1 }) }), response: { 201: Loan } },
  )
  .delete('/:id', () => undefined)
  .get('/catalog', () => ['book-1', 'book-2'], { public: true })
  .get(
    '/slow',
    async () => {
      await Bun.sleep(200)
      return 'late'
    },
    { public: true, timeout: '50ms' },
  )
  .get(
    '/boom',
    () => {
      throw new Error('connection failed: password=hunter2')
    },
    { public: true },
  )
