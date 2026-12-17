// #region routes
// src/modules/books/books.routes.ts: unchanged from part 1, except `errors`
import { routes, t } from 'temenos'
import { Book, BookError, NewBook } from './books.schema'
import { bookService } from './books.service'

export const bookRoutes = routes('/books', { tag: 'Books', errors: BookError })
  .get('/', () => bookService.list(), { public: true, response: t.Array(Book) })
  .post('/', ({ body }) => bookService.add(body), {
    role: 'admin',
    body: NewBook,
    response: Book,
  })
  .post('/:id/borrow', ({ params }) => bookService.borrow(params.id), {
    params: t.Object({ id: t.Numeric() }),
    response: Book,
  })
// #endregion routes
