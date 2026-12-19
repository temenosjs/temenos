// The app the load test runs against: a small library over Postgres (Drizzle) and Redis, logged in
// with JWT, with a WebSocket route and an SSE stream on one realtime channel. Start several copies
// on different ports to test fan-out across instances (Redis pub/sub). Not part of the published
// packages: see README.md.
import { drizzle as drizzlePlugin, resource } from '@temenosjs/drizzle'
import { timestamps } from '@temenosjs/drizzle/columns'
import { jwt } from '@temenosjs/jwt'
import { redis } from '@temenosjs/redis'
import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, currentUser, database, defineChannel, realtime, routes, t } from 'temenos'

export const books = pgTable('books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  isbn: text('isbn').notNull().unique(),
  copies: integer('copies').notNull().default(1),
  ...timestamps(),
})

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://temenos@127.0.0.1:15429/temenos_load'
const db = database(
  drizzle({
    client: new SQL({
      url: DATABASE_URL,
      max: Number(process.env.DB_POOL ?? 10),
      connection: { statement_timeout: 30_000 },
    }),
    schema: { books },
  }),
)

export const bookUpdates = defineChannel(
  'book-updates',
  t.Object({ bookId: t.Number(), status: t.String(), sentAt: t.Number() }),
)

const live = routes('/live')
  .ws('/socket', {
    channels: [bookUpdates],
    body: t.Object({ type: t.String(), bookId: t.Optional(t.Number()), t: t.Optional(t.Number()) }),
    messageLimit: false,
    async message(_ws, body) {
      if (body.type === 'ping') return { pong: body.t ?? 0 }
      if (body.type === 'borrow') {
        await realtime.publish(bookUpdates, {
          bookId: body.bookId ?? 0,
          status: 'borrowed',
          sentAt: Date.now(),
        })
        return { ok: true, by: currentUser()?.id }
      }
      return { unknown: body.type }
    },
  })
  .get('/stream', ({ request }) => realtime.stream(bookUpdates, request))
  // publishes one message to every socket and stream of every instance
  .post(
    '/publish',
    async ({ body }) => {
      await realtime.publish(bookUpdates, { ...body, sentAt: Date.now() })
      return { ok: true }
    },
    { body: t.Object({ bookId: t.Number(), status: t.String() }) },
  )

const booksRoutes = resource(books, {
  prefix: '/books',
  access: { list: 'public', view: 'public', create: 'member', update: 'admin', delete: 'admin' },
  filter: ['author'],
  sort: ['title', 'createdAt'],
  search: ['title', 'author'],
})

export const app = createApp({
  logger: { level: (process.env.LOG_LEVEL as 'info') ?? 'info' },
  security: { rateLimit: false },
  ops: { metrics: true },
})
  .use(drizzlePlugin(db))
  .use(jwt({ secret: process.env.JWT_SECRET ?? 'load-test-secret-load-test-secret-0123' }))
  .use(redis({ url: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/7' }))
  .use(booksRoutes)
  .use(live)

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3000)
  app.listen(port)
}
