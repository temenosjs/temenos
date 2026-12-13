import { routes, t } from 'temenos'
import { Book, NewBook } from './books.schema'
import { bookService } from './books.service'

// #region routes
export const bookRoutes = routes('/books', { tag: 'Books' })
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
