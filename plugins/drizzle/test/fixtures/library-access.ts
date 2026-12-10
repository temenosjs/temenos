// Loans whose access rules cover every kind of rule resource() accepts, written as a user would.
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database } from 'temenos'
import { drizzle } from '../../src'
import { resource } from '../../src/resource'
import { TEST_DATABASE_URL } from './library'

// src/modules/loans/loan.schema.ts
export const loans = pgTable('acc_loans', {
  id: serial('id').primaryKey(),
  memberId: text('member_id').notNull(),
  title: text('title').notNull(),
  days: integer('days').notNull().default(14),
  status: text('status').notNull().default('open'),
})

export const client = new SQL(TEST_DATABASE_URL)
export const db = database(drizzleClient({ client, schema: { loans } }))

// src/modules/loans/loan.routes.ts
export const loanRoutes = resource(loans, {
  access: {
    list: { owner: 'memberId' },
    view: { owner: 'memberId' },
    create: { owner: 'memberId' },
    // a librarian may change any open loan; a member only their own
    update: (user, row) =>
      (user as { role?: string }).role === 'librarian' ||
      (row.memberId === user.id && row.status === 'open'),
    delete: ['librarian', 'admin'],
  },
  filter: ['memberId', 'status'],
  search: ['title'],
})

export const app = createApp().use(drizzle(db)).use(loanRoutes)

export async function resetLoans(): Promise<void> {
  await client`drop table if exists acc_loans`
  await client`create table acc_loans (
    id serial primary key, member_id text not null, title text not null,
    days integer not null default 14, status text not null default 'open'
  )`
  await client`insert into acc_loans (member_id, title, status) values
    ('ann', 'Emma', 'open'),
    ('ann', 'Persuasion', 'closed'),
    ('bob', 'Ulysses', 'open')`
}
