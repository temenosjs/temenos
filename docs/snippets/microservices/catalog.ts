import { createApp, errors, routes, t } from 'temenos'
import { callerService } from 'temenos/services'

export const BookError = errors({
  NOT_FOUND: [404, 'No such book'],
  WITHDRAWN: [410, 'The book was withdrawn'],
})

const books = new Map([
  ['b1', { id: 'b1', title: 'The Dispossessed', copies: 2 }],
  ['b2', { id: 'b2', title: 'An Old Almanac', copies: 0 }],
])

// #region callee
// services/catalog/src/modules/books/books.routes.ts: an ordinary module
export const bookRoutes = routes('/books', { errors: BookError, public: true }).get(
  '/:id',
  ({ params }) => {
    const book = books.get(params.id)
    if (!book) throw BookError.NOT_FOUND()
    if (book.copies === 0) throw BookError.WITHDRAWN()
    return book
  },
  { response: t.Object({ id: t.String(), title: t.String(), copies: t.Number() }) },
)

// only the other services of the system may call these
export const reservationRoutes = routes('/internal/books', { internal: true }).post(
  '/:id/reserve',
  ({ params, user }) => ({
    bookId: params.id,
    for: user?.id ?? null, // the user the calling service acts for
    by: callerService(), // 'loans'
  }),
)
// #endregion callee

// #region app
// services/catalog/src/app.ts
export const app = createApp({ service: { name: 'catalog' } })
  .use(bookRoutes)
  .use(reservationRoutes)

export type App = typeof app
// #endregion app
