// The same API on Temenos with its defaults: request context, timeouts, validation, error handling,
// security headers, CSRF, body limit, rate limit, idempotency keys, and one log line per request.
// REQUEST_LOG=off turns only the log lines off.
import { drizzle } from '@temenosjs/drizzle'
import { asc, eq } from 'drizzle-orm'
import { createApp, database, NotFoundException, routes } from 'temenos'
import { books, db as client } from './db'
import { BookId, BookPage, Loan, Member } from './schemas'

const db = database(client)

const api = routes('', { public: true })
  .get('/hello', () => ({ message: 'hello' }))
  .get('/members/:id', ({ params, query }) => ({ id: params.id, loans: query.loans }), Member)
  .post('/loans', ({ body }) => ({ id: 1, ...body }), Loan)
  .get(
    '/books/:id',
    async ({ params }) => {
      const [book] = await db.select().from(books).where(eq(books.id, params.id))
      if (!book) throw new NotFoundException()
      return book
    },
    BookId,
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

createApp({
  // counted on every request as in production, but never answers 429 during a run
  security: { rateLimit: { max: 1e9, per: '1h' } },
  logger: { level: process.env.REQUEST_LOG === 'off' ? 'warn' : 'info' },
})
  .use(drizzle(db))
  .use(api)
  .listen(Number(process.env.PORT ?? 3000))
