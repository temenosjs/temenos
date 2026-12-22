// A small library app on Kysely, written the way a user would: db.ts, services, routes.
import { type Generated, Kysely, PostgresDialect, sql } from 'kysely'
import { Pool } from 'pg'
import { createApp, database, emit, event, on, routes, t, transaction } from 'temenos'
import { kysely } from '../../src'

export const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'

export interface DB {
  ky_members: { id: Generated<number>; email: string; name: string }
  ky_loans: { id: Generated<number>; member_id: number; book_id: number }
}

export const pool = new Pool({ connectionString: URL })
export const client = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) })
export const db = database(client)

export const reachable = await sql`select 1`.execute(client).then(
  () => true,
  () => false,
)

export const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))

export const memberRoutes = routes('/members').post(
  '/',
  async ({ body }) =>
    db.insertInto('ky_members').values(body).returning('id').executeTakeFirstOrThrow(),
  { body: t.Object({ email: t.String(), name: t.String() }), public: true },
)

export const loanRoutes = routes('/loans').post(
  '/',
  ({ body }) =>
    transaction(async () => {
      const loan = await db
        .insertInto('ky_loans')
        .values({ member_id: body.memberId, book_id: body.bookId })
        .returning('id')
        .executeTakeFirstOrThrow()
      emit(LoanCreated, { loanId: String(loan.id) })
      return loan
    }),
  { body: t.Object({ memberId: t.Number(), bookId: t.Number() }), public: true },
)

export const setup = async () => {
  await sql`drop table if exists ky_loans, ky_members, ky_outbox, ky_files, ky_audit`.execute(
    client,
  )
  await sql`create table ky_members (id serial primary key, email text not null unique, name text not null)`.execute(
    client,
  )
  await sql`create table ky_loans (id serial primary key, member_id int not null references ky_members(id), book_id int not null)`.execute(
    client,
  )
  await sql`create table ky_outbox (
    id text primary key, name text not null, payload jsonb not null, request_id text, user_id text, tenant_id text,
    created_at timestamptz not null default now(), attempts integer not null default 0,
    next_attempt_at timestamptz not null default now(), locked_until timestamptz,
    delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]')`.execute(
    client,
  )
  await sql`create table ky_files (
    key text primary key, size bigint not null, content_type text not null, private boolean not null default true,
    pii boolean not null default false, owner_type text, owner_id text,
    created_at timestamptz not null default now(), confirmed_at timestamptz)`.execute(client)
  await sql`create table ky_audit (
    id text primary key, action text not null, actor_id text, api_key_id text, target_type text, target_id text,
    changes jsonb, meta jsonb, request_id text, ip text, tenant_id text, created_at timestamptz not null)`.execute(
    client,
  )
}
export const teardown = async () => {
  if (reachable)
    await sql`drop table if exists ky_loans, ky_members, ky_outbox, ky_files, ky_audit`.execute(
      client,
    )
  await client.destroy()
}
export const resetTables = async () => {
  await sql`truncate ky_loans, ky_members, ky_outbox, ky_files, ky_audit restart identity cascade`.execute(
    client,
  )
}

export const app = () =>
  createApp()
    .use(kysely(db, { outbox: 'ky_outbox', files: 'ky_files', audit: 'ky_audit' }))
    .use(on(LoanCreated, () => {}))
    .use(memberRoutes)
    .use(loanRoutes)
