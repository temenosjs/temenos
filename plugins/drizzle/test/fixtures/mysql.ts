// A small library app on MySQL, written the way a user would: db.ts, schema, services, routes.
import { eq } from 'drizzle-orm'
import { int, mysqlTable, uniqueIndex, varchar } from 'drizzle-orm/mysql-core'
import { drizzle as drizzleClient } from 'drizzle-orm/mysql2'
import { createPool } from 'mysql2/promise'
import { createApp, database, routes, t, transaction } from 'temenos'
import { drizzle, filesTable, outboxTable, resource } from '../../src/mysql'
import { softDelete, timestamps, version } from '../../src/mysql/columns'

export const MYSQL_URL =
  process.env.TEST_MYSQL_URL ?? 'mysql://temenos:temenos@127.0.0.1:13069/temenos_test'

// the test database is local with a throwaway password; the driver refuses the key exchange otherwise
export const pool = createPool({
  uri: MYSQL_URL,
  allowPublicKeyRetrieval: true,
  connectionLimit: 20,
})

export const members = mysqlTable(
  'my_members',
  {
    id: int('id').autoincrement().primaryKey(),
    email: varchar('email', { length: 190 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    ...timestamps(),
    ...softDelete(),
    ...version(),
  },
  (table) => [uniqueIndex('my_members_email_uq').on(table.email)],
)
export const loans = mysqlTable('my_loans', {
  id: int('id').autoincrement().primaryKey(),
  memberId: int('member_id')
    .notNull()
    .references(() => members.id),
  bookId: int('book_id').notNull(),
})
export const outboxEvents = outboxTable('my_outbox')
export const files = filesTable('my_files')

const schema = { members, loans }
export const db = database(drizzleClient({ client: pool, schema, mode: 'default' }))

export const memberRoutes = resource(members, {
  access: { list: 'public', view: 'public', create: 'public', update: 'public', delete: 'public' },
  prefix: '/members',
  filter: ['name'],
  sort: ['name', 'createdAt'],
  search: ['name', 'email'],
})

export const loanRoutes = routes('/loans').post(
  '/',
  ({ body }) =>
    transaction(async () => {
      const [{ insertId }] = (await db.insert(loans).values(body)) as unknown as [
        { insertId: number },
      ]
      const [row] = await db.select().from(loans).where(eq(loans.id, insertId))
      return row as never
    }),
  { body: t.Object({ memberId: t.Number(), bookId: t.Number() }) },
)

export const app = createApp()
  .use(drizzle(db, { outbox: outboxEvents, files }))
  .use(memberRoutes)
  .use(loanRoutes)

export async function resetTables() {
  await pool.query('set foreign_key_checks = 0')
  await pool.query('drop table if exists my_loans, my_members, my_outbox, my_files')
  await pool.query('set foreign_key_checks = 1')
  await pool.query(`create table my_members (
    id int auto_increment primary key, email varchar(190) not null, name varchar(100) not null,
    created_at datetime(3) not null default (utc_timestamp(3)), updated_at datetime(3) not null default (utc_timestamp(3)),
    deleted_at datetime(3) null, version int not null default 1, unique key my_members_email_uq (email))`)
  await pool.query(`create table my_loans (
    id int auto_increment primary key, member_id int not null, book_id int not null,
    constraint my_loans_member_fk foreign key (member_id) references my_members(id))`)
  await pool.query(`create table my_outbox (
    id varchar(64) primary key, name varchar(255) not null, payload json not null, request_id varchar(255), user_id varchar(255),
    created_at datetime(3) not null default (utc_timestamp(3)), attempts int not null default 0,
    next_attempt_at datetime(3) not null default (utc_timestamp(3)), locked_until datetime(3), delivered_at datetime(3),
    failed_at datetime(3), last_error text, done json not null default (json_array()), key my_outbox_due_idx (next_attempt_at))`)
  await pool.query(`create table my_files (
    \`key\` varchar(512) primary key, size bigint not null, content_type varchar(255) not null, private boolean not null default true,
    pii boolean not null default false, owner_type varchar(255), owner_id varchar(255),
    created_at datetime(3) not null default (utc_timestamp(3)), confirmed_at datetime(3))`)
}
