import {
  auditTable,
  deleteAudited,
  drizzle,
  insertAudited,
  resource,
  updateAudited,
} from '@temenosjs/drizzle'
import { encrypted } from '@temenosjs/drizzle/columns'
import { SQL } from 'bun'
import { eq, sql } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core'
import {
  audit,
  createApp,
  cron,
  database,
  NotFoundException,
  routes,
  t,
  transaction,
} from 'temenos'

// the key comes from the environment; in an app it is set in .env, not in code
process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 9).toString('base64')

// #region schema
// src/database/schema.ts
export const auditLog = auditTable() // the table audit_log
// #endregion schema

export const books = pgTable('guide_audit_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  copies: integer('copies').notNull().default(1),
})
export const members = pgTable('guide_audit_members', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  phone: encrypted('phone'),
})
export const loans = pgTable('guide_audit_loans', {
  id: serial('id').primaryKey(),
  bookId: integer('book_id').notNull(),
  returnedAt: timestamp('returned_at', { withTimezone: true }),
})

export const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
)
export const db = database(drizzleClient({ client, schema: { books, members, loans, auditLog } }))

// #region resource
// src/modules/books/books.routes.ts
export const bookRoutes = resource(books, {
  prefix: '/books',
  access: { list: 'auth', view: 'auth', create: 'admin', update: 'admin', delete: 'admin' },
  audit: true,
})
// #endregion resource

// #region service
// src/modules/members/members.service.ts
export const memberService = {
  async add(values: { name: string; phone?: string }) {
    const [member] = await insertAudited(members, values)
    return member
  },

  async rename(id: number, name: string) {
    const [member] = await updateAudited(members, eq(members.id, id), { name })
    if (!member) throw new NotFoundException('Member not found')
    return member
  },

  async remove(id: number, reason: string) {
    await deleteAudited(members, eq(members.id, id), { meta: { reason } })
  },
}
// #endregion service

// #region record
// src/modules/loans/loans.service.ts
export const loanService = {
  giveBack(id: number) {
    return transaction(async () => {
      const [loan] = await db
        .update(loans)
        .set({ returnedAt: new Date() })
        .where(eq(loans.id, id))
        .returning()
      if (!loan) throw new NotFoundException('Loan not found')
      await db
        .update(books)
        .set({ copies: sql`${books.copies} + 1` })
        .where(eq(books.id, loan.bookId))
      await audit.record('loan.returned', {
        target: { type: 'loan', id },
        meta: { bookId: loan.bookId },
      })
      return loan
    })
  },
}
// #endregion record

// #region history
// src/modules/audit/audit.routes.ts
export const auditRoutes = routes('/audit').get(
  '/',
  ({ query }) =>
    audit.list({
      ...(query.type ? { target: { type: query.type, ...(query.id && { id: query.id }) } } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    }),
  {
    role: 'admin',
    query: t.Object({
      type: t.Optional(t.String()),
      id: t.Optional(t.String()),
      actorId: t.Optional(t.String()),
      cursor: t.Optional(t.String()),
    }),
  },
)
// #endregion history

// #region retention
// src/modules/audit/audit.service.ts
const YEAR = 365 * 24 * 60 * 60 * 1000

export const trimAuditLog = cron('trim-audit-log', '0 3 * * *', async () => {
  await audit.deleteBefore(new Date(Date.now() - 2 * YEAR), { allTenants: true })
})
// #endregion retention

const loanRoutes = routes('/loans').post(
  '/:id/return',
  ({ params }) => loanService.giveBack(params.id),
  {
    params: t.Object({ id: t.Numeric() }),
  },
)
const memberRoutes = routes('/members')
  .post('/', ({ body }) => memberService.add(body), {
    body: t.Object({ name: t.String(), phone: t.Optional(t.String()) }),
  })
  .patch('/:id', ({ params, body }) => memberService.rename(params.id, body.name), {
    params: t.Object({ id: t.Numeric() }),
    body: t.Object({ name: t.String() }),
  })
  .delete('/:id', ({ params, query }) => memberService.remove(params.id, query.reason), {
    params: t.Object({ id: t.Numeric() }),
    query: t.Object({ reason: t.String() }),
  })

// #region app
// src/app.ts
export const app = createApp()
  .use(drizzle(db, { audit: auditLog }))
  .use(bookRoutes)
  .use(auditRoutes)
  .use(trimAuditLog)
// #endregion app
app.use(memberRoutes).use(loanRoutes)
