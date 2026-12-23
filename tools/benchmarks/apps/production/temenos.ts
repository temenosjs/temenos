// The production API on Temenos: its defaults, plus the login, Redis and metrics an app turns on.
import { drizzle } from '@temenosjs/drizzle'
import { jwt } from '@temenosjs/jwt'
import { redis } from '@temenosjs/redis'
import { asc, eq } from 'drizzle-orm'
import {
  cache,
  createApp,
  currentUser,
  database,
  NotFoundException,
  routes,
  transaction,
} from 'temenos'
import { books, db as client } from '../db'
import { BookId, BookPage, Loan } from '../schemas'
import { JWT_SECRET, loans, RATE_LIMIT, REDIS_URL } from './settings'

const db = database(client)

async function book(id: number) {
  const [found] = await db.select().from(books).where(eq(books.id, id))
  if (!found) throw new NotFoundException()
  return found
}

const api = routes('')
  .get('/hello', () => ({ message: 'hello' }), { public: true })
  .get('/me', () => ({ id: currentUser()?.id }))
  .get('/books/:id', ({ params }) => book(params.id), BookId)
  .get(
    '/books/:id/cached',
    ({ params }) => cache.wrap(`book:${params.id}`, () => book(params.id), { ttl: 60 }),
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
  .post(
    '/loans',
    ({ body }) =>
      transaction(async () => {
        const memberId = currentUser()?.id ?? ''
        const [saved] = await db
          .insert(loans)
          .values({ memberId, ...body })
          .returning()
        return { title: saved?.title, days: saved?.days }
      }),
    Loan,
  )

createApp({
  security: { rateLimit: { max: RATE_LIMIT.max, per: RATE_LIMIT.windowSeconds } },
  ops: { metrics: true },
})
  .use(drizzle(db))
  .use(redis({ url: REDIS_URL }))
  .use(jwt({ secret: JWT_SECRET }))
  .use(api)
  .listen(Number(process.env.PORT ?? 3000))
