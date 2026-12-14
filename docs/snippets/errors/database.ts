import { drizzle } from '@temenosjs/drizzle'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { integer, pgTable, serial, text, unique } from 'drizzle-orm/pg-core'
import { createApp, database, errors, routes, t } from 'temenos'

export const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
)

export const members = pgTable('guide_err_members', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
})
export const loans = pgTable(
  'guide_err_loans',
  {
    id: serial('id').primaryKey(),
    memberId: integer('member_id')
      .notNull()
      .references(() => members.id),
    bookId: integer('book_id').notNull(),
  },
  (table) => [unique('guide_one_loan_per_book').on(table.bookId)],
)

// pass `schema` so errors name your fields (`memberId`), not columns (`member_id`)
const db = database(drizzleClient({ client, schema: { members, loans } }))

// #region errors
export const LoanError = errors({
  // when this constraint is violated, the client gets ALREADY_BORROWED instead of DUPLICATE
  ALREADY_BORROWED: [
    409,
    'This book is already on loan',
    { constraint: 'guide_one_loan_per_book' },
  ],
})

export const loanRoutes = routes('/loans', { errors: LoanError }).post(
  '/',
  async ({ body }) => (await db.insert(loans).values(body).returning())[0],
  { body: t.Object({ memberId: t.Integer(), bookId: t.Integer() }) },
)
// #endregion errors

export const memberRoutes = routes('/members').post(
  '/',
  async ({ body }) => (await db.insert(members).values(body).returning())[0],
  { body: t.Object({ email: t.String() }) },
)

export const app = createApp().use(drizzle(db)).use(memberRoutes).use(loanRoutes)
