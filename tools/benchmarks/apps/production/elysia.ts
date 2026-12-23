// The production API on plain Elysia: its routing and validation, with the features of by-hand.ts.
import { Elysia } from 'elysia'
import { BookPage, digits, Loan } from '../schemas'
import { cached, handle, metricsText } from './by-hand'
import { book, bookPage, borrow } from './queries'

type Server = { requestIP(request: Request): { address: string } | null } | null
const ip = (server: Server, request: Request) => server?.requestIP(request)?.address ?? ''

new Elysia({ serve: { maxRequestBodySize: 1024 * 1024 } })
  .get('/hello', () => ({ message: 'hello' }))
  .get('/metrics', () => metricsText())
  .get('/me', ({ request, server }) =>
    handle(request, '/me', ip(server, request), ({ id }) => ({ id })),
  )
  .get(
    '/books/:id',
    ({ request, server, params }) =>
      handle(request, '/books/:id', ip(server, request), () => book(Number(params.id))),
    { params: digits },
  )
  .get(
    '/books/:id/cached',
    ({ request, server, params }) =>
      handle(request, '/books/:id/cached', ip(server, request), () =>
        cached(`by-hand:book:${params.id}`, () => book(Number(params.id))),
      ),
    { params: digits },
  )
  .get(
    '/books',
    ({ request, server, query }) =>
      handle(request, '/books', ip(server, request), () => bookPage(query.page ?? 1)),
    BookPage,
  )
  .post(
    '/loans',
    ({ request, server, body }) =>
      handle(request, '/loans', ip(server, request), (member) => borrow(member.id, body), 201),
    Loan,
  )
  .listen(Number(process.env.PORT ?? 3000))
