import { createApp, errors, NotFoundException, routes, t } from 'temenos'

const LoanError = errors({ ALREADY_BORROWED: [409, 'This book is on loan'] })
const Book = t.Object({ id: t.String(), title: t.String(), addedAt: t.String() })
const books = [{ id: '1', title: 'Dune', addedAt: '2026-12-01T09:00:00.000Z' }]

const bookRoutes = routes('/books', { public: true })
  .get('/', () => books, { response: t.Array(Book) })
  .get(
    '/:id',
    ({ params }) => {
      const book = books.find((b) => b.id === params.id)
      if (!book) throw new NotFoundException('There is no such book')
      return book
    },
    { params: t.Object({ id: t.String() }), response: Book },
  )

const loanRoutes = routes('/loans', { public: true, errors: LoanError }).post(
  '/',
  ({ body }) => {
    if (body.bookId === '1') throw LoanError.ALREADY_BORROWED()
    return { bookId: body.bookId }
  },
  { body: t.Object({ bookId: t.String({ minLength: 1 }) }) },
)

export const app = createApp({ logger: { level: 'silent' } })
  .use(bookRoutes)
  .use(loanRoutes)
export type App = typeof app
