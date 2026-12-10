// A library app with real constraints, written the way a user would. The Drizzle client gets its
// `schema`, so violations report API field names (`memberId`), not columns (`member_id`).
import { SQL } from 'bun'
import { eq, sql } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { check, integer, pgTable, serial, text, unique } from 'drizzle-orm/pg-core'
import { createApp, database, errors, NotFoundException, routes, t } from 'temenos'
import { drizzle } from '../../src'
import { TEST_DATABASE_URL } from './library'

// src/database/schema.ts
export const members = pgTable('err_members', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique('err_members_email_key'),
  name: text('name').notNull(),
})
export const loans = pgTable(
  'err_loans',
  {
    id: serial('id').primaryKey(),
    memberId: integer('member_id')
      .notNull()
      .references(() => members.id),
    bookId: integer('book_id').notNull(),
  },
  (table) => [unique('one_active_loan_per_book').on(table.bookId)],
)
export const fines = pgTable(
  'err_fines',
  {
    id: serial('id').primaryKey(),
    memberId: integer('member_id').notNull(),
    amount: integer('amount').notNull(),
  },
  (table) => [check('err_fines_amount_positive', sql`${table.amount} > 0`)],
)

// src/database/db.ts
export const client = new SQL(TEST_DATABASE_URL)
export const db = database(drizzleClient({ client, schema: { members, loans, fines } }))

// src/modules/loans/loan.schema.ts
export const LoanError = errors({
  ALREADY_BORROWED: [
    409,
    'This book is already on loan',
    { constraint: 'one_active_loan_per_book' },
  ],
})

// services: plain inserts; the database enforces the rules
export const memberService = {
  // `name` is optional in the API by mistake; the database's not-null rule still protects it
  async create(input: { email: string; name?: string }) {
    const [member] = await db
      .insert(members)
      .values(input as typeof members.$inferInsert)
      .returning()
    return member
  },
  async remove(id: number) {
    const [member] = await db.delete(members).where(eq(members.id, id)).returning()
    if (!member) throw new NotFoundException('Member not found')
  },
}
export const loanService = {
  async borrow(memberId: number, bookId: number) {
    const [loan] = await db.insert(loans).values({ memberId, bookId }).returning()
    return loan
  },
}
export const fineService = {
  async charge(memberId: number, amount: number) {
    await db.insert(fines).values({ memberId, amount })
  },
}

// routes
export const memberRoutes = routes('/members')
  .post('/', ({ body }) => memberService.create(body), {
    body: t.Object({ email: t.String(), name: t.Optional(t.String()) }),
  })
  .delete('/:id', ({ params }) => memberService.remove(params.id), {
    params: t.Object({ id: t.Numeric() }),
  })
export const loanRoutes = routes('/loans', { errors: LoanError }).post(
  '/',
  ({ body }) => loanService.borrow(body.memberId, body.bookId),
  { body: t.Object({ memberId: t.Integer(), bookId: t.Integer() }) },
)
export const fineRoutes = routes('/fines').post(
  '/',
  ({ body }) => fineService.charge(body.memberId, body.amount),
  { body: t.Object({ memberId: t.Integer(), amount: t.Integer() }) },
)

export const app = createApp().use(drizzle(db)).use(memberRoutes).use(loanRoutes).use(fineRoutes)

export async function resetTables(): Promise<void> {
  await client`drop table if exists err_loans, err_fines, err_members`
  await client`create table err_members (id serial primary key, email text not null, name text not null, constraint err_members_email_key unique (email))`
  await client`create table err_loans (id serial primary key, member_id integer not null references err_members(id), book_id integer not null, constraint one_active_loan_per_book unique (book_id))`
  await client`create table err_fines (id serial primary key, member_id integer not null, amount integer not null, constraint err_fines_amount_positive check (amount > 0))`
}
