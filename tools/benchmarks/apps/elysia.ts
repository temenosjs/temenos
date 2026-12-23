// The same API on plain Elysia: routing and validation, and nothing else.
import { asc, eq } from 'drizzle-orm'
import { Elysia, status } from 'elysia'
import { books, db } from './db'
import { BookPage, digits, Loan, Member } from './schemas'

new Elysia()
  .get('/hello', () => ({ message: 'hello' }))
  .get('/members/:id', ({ params, query }) => ({ id: Number(params.id), loans: query.loans }), {
    params: digits,
    query: Member.query,
  })
  .post('/loans', ({ body }) => status(201, { id: 1, ...body }), Loan)
  .get(
    '/books/:id',
    async ({ params }) => {
      const [book] = await db
        .select()
        .from(books)
        .where(eq(books.id, Number(params.id)))
      return book ?? status(404, { error: 'missing' })
    },
    { params: digits },
  )
  .get(
    '/books',
    async ({ query }) => {
      const page = query.page ?? 1
      const data = await db
        .select()
        .from(books)
        .orderBy(asc(books.id))
        .limit(20)
        .offset((page - 1) * 20)
      return { data, page }
    },
    BookPage,
  )
  .listen(Number(process.env.PORT ?? 3000), ({ port }) => console.error(`listening on ${port}`))
