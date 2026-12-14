// A consumer of the published tarballs: every subpath, and a typed client across the boundary.
import { treaty } from '@elysiajs/eden'
// @temenosjs/drizzle
import {
  defineFactory,
  defineSeed,
  drizzle,
  fromTable,
  paginate,
  resource,
} from '@temenosjs/drizzle'
// @temenosjs/drizzle/columns
import {
  audited,
  encrypted,
  money,
  notDeleted,
  softDelete,
  timestamps,
  updateVersioned,
  version,
} from '@temenosjs/drizzle/columns'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { boolean, integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
// temenos (root)
import {
  createApp,
  currentUser,
  Database,
  database,
  defineEnv,
  definePlugin,
  errors,
  HttpStatus,
  NotFoundException,
  provider,
  routes,
  t,
  transaction,
  verifyWebhook,
} from 'temenos'
// temenos/cli
import { defineProjectConfig } from 'temenos/cli'
// temenos/crypto
import { decrypt, encrypt, hash, reencrypt, verify } from 'temenos/crypto'
// temenos/schemas
import { Email, listQuery, Money, Pagination, Phone, paginated, rupees } from 'temenos/schemas'
// temenos/testing
import { testApp, testModule } from 'temenos/testing'
// temenos/time
import { formatLocal, localDay } from 'temenos/time'

export const env = defineEnv({ GREETING: t.String({ default: 'hello' }) })

export const users = pgTable('u', { id: text('id').primaryKey() })
export const books = pgTable('smoke_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  year: integer('year').notNull(),
  available: boolean('available').notNull().default(true),
  fine: money('fine'),
  secret: encrypted('secret'),
  ...timestamps(),
  ...softDelete(),
  ...version(),
  ...audited(users),
})

const client = new SQL(process.env.DATABASE_URL ?? 'postgres://x:y@localhost:1/none', { max: 1 })
export const db = database(drizzleClient({ client, schema: { books, users } }))

export const BookError = errors({ NOT_LENDABLE: [HttpStatus.CONFLICT, 'Not lendable'] })

const Book = fromTable(books, { omit: ['deletedAt'] })
const browsing = { filter: ['year'], sort: ['title'], search: ['title', 'author'] } as const

export const bookService = {
  async rename(id: number, title: string) {
    const [book] = await db.select().from(books).where(notDeleted(books))
    if (!book) throw new NotFoundException('Book not found')
    return transaction(() => updateVersioned(books, book, { title }))
  },
  who: () => currentUser()?.id ?? 'nobody',
}

export const listRoutes = routes('/catalogue', { errors: BookError }).get(
  '/',
  ({ query }) => paginate(books, query, browsing),
  { query: listQuery(Book, browsing), response: paginated(Book) },
)

export const bookRoutes = resource(books, {
  access: { list: 'auth', view: 'public' },
  hide: ['secret'],
  filter: ['year'],
  sort: ['title'],
})

export const app = createApp({ timezone: 'Asia/Kolkata' })
  .use(drizzle(db))
  .use(listRoutes)
  .use(bookRoutes)

export const bookFactory = defineFactory(db, books, ({ seq, fake }) => ({
  title: `Book ${seq}`,
  author: fake.name(),
  year: 1900 + (seq % 100),
}))
export const seedBooks = defineSeed('books', async () => {
  await bookFactory.createMany(2)
})

// the typed client across the package boundary: this is what must not degrade to `any`
const api = treaty<typeof app>('localhost')
export async function typedClient() {
  const page = await api.catalogue.get({ query: {} })
  const total: number | undefined = page.data?.meta.total
  const title: string | undefined = page.data?.data[0]?.title
  // @ts-expect-error the list is a page of books, never `any`
  const notAny: number = page.data

  const one = await api.smoke_books({ id: 1 }).get()
  // @ts-expect-error one book is an object, never `any`
  const notAnyOne: number = one.data

  return { total, title, notAny, notAnyOne, m: Money(), p: Phone(), e: Email, pg: Pagination }
}

export const extras = {
  rupees: rupees(12.5),
  day: localDay(new Date()),
  formatted: formatLocal(new Date(), 'yyyy-MM-dd'),
  t: testApp,
  tm: testModule,
  provider,
  Database,
  definePlugin,
  verifyWebhook,
  projectConfig: defineProjectConfig({ validation: 'typebox' }),
  crypto: { decrypt, encrypt, hash, reencrypt, verify },
}
