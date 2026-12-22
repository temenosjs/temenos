// ADR-158: the audit table per dialect, and changes recorded in the same transaction as the write.
import { Database as BunSqlite } from 'bun:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { eq, sql } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { integer as liteInteger, text as liteText, sqliteTable } from 'drizzle-orm/sqlite-core'
import { type AuditEntry, audit, createApp, database, runWithContext, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { auditStoreContract } from 'temenos/testing/contracts'
import { auditTable, deleteAudited, drizzle, insertAudited, resource, updateAudited } from '../src'
import { auditStore } from '../src/audit-store'
import { encrypted, softDelete, timestamps, updateVersioned, version } from '../src/columns'
import * as mysql from '../src/mysql'
import * as mysqlColumns from '../src/mysql/columns'
import * as sqlite from '../src/sqlite'
import * as sqliteColumns from '../src/sqlite/columns'
import { TEST_DATABASE_URL } from './fixtures/library'
import { db as mysqlDb, pool } from './fixtures/mysql'

process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')

const client = new SQL(TEST_DATABASE_URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('audit log tests skipped: run `docker compose up -d postgres`')
const mysqlReachable = await pool.query('select 1').then(
  () => true,
  () => false,
)

const auditLog = auditTable('au_log')
const books = pgTable('au_books', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  copies: integer('copies').notNull().default(1),
  shelfCode: text('shelf_code'),
  ...timestamps(),
  ...version(),
})
const members = pgTable('au_members', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  phone: encrypted('phone'),
  ...softDelete(),
})
const raw = drizzleClient({ client, schema: { books, members } })
const db = database(raw)

const everyone = {
  list: 'auth',
  view: 'auth',
  create: 'auth',
  update: 'auth',
  delete: 'auth',
} as const
const silent = { logger: { level: 'silent' as const } }
const app = createApp(silent)
  .use(drizzle(db, { audit: auditLog }))
  .use(resource(books, { prefix: '/books', audit: true, hide: ['shelfCode'], access: everyone }))
  .use(resource(members, { prefix: '/members', audit: true, access: everyone }))

class Rollback extends Error {}
const rollingBack =
  (open: (fn: (tx: unknown) => Promise<void>) => Promise<unknown>) =>
  async (fn: (tx: unknown) => Promise<void>, rollback: boolean) => {
    try {
      await open(async (tx) => {
        await fn(tx)
        if (rollback) throw new Rollback()
      })
    } catch (error) {
      if (!(error instanceof Rollback)) throw error
    }
  }

const AUDIT_DDL = `id text primary key, action text not null, actor_id text, api_key_id text,
  target_type text, target_id text, changes jsonb, meta jsonb, request_id text, ip text,
  tenant_id text, created_at timestamptz not null`

beforeAll(async () => {
  if (!reachable) return
  await client.unsafe('drop table if exists au_log, au_contract, au_books, au_members')
  await client.unsafe(`create table au_log (${AUDIT_DDL})`)
  await client.unsafe(`create table au_contract (${AUDIT_DDL})`)
  await client`create table au_books (id serial primary key, title text not null unique,
    copies integer not null default 1, shelf_code text, created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(), version integer not null default 1)`
  await client`create table au_members (id text primary key, name text not null, phone text,
    deleted_at timestamptz)`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists au_log, au_contract, au_books, au_members`
  await client.close()
  if (mysqlReachable) await pool.query('drop table if exists my_audit, my_audit_books')
})

describe.skipIf(!reachable)('Postgres', () => {
  auditStoreContract('drizzle Postgres', () => ({
    store: auditStore(raw, auditTable('au_contract')),
    transaction: rollingBack((fn) => raw.transaction(fn)),
  }))
})

const mysqlBooks = mysqlTable('my_audit_books', {
  id: int('id').autoincrement().primaryKey(),
  title: varchar('title', { length: 100 }).notNull(),
  pin: mysqlColumns.encrypted('pin'),
})
if (mysqlReachable) {
  await pool.query('drop table if exists my_audit, my_audit_books')
  await pool.query(`create table my_audit (id varchar(36) primary key, action varchar(200) not null,
    actor_id varchar(191), api_key_id varchar(191), target_type varchar(191), target_id varchar(255),
    changes json, meta json, request_id varchar(191), ip varchar(64), tenant_id varchar(64),
    created_at datetime(3) not null,
    key a (target_type, target_id, id), key b (actor_id, id), key c (tenant_id, id), key d (created_at))`)
  await pool.query(
    'create table my_audit_books (id int auto_increment primary key, title varchar(100) not null, pin text)',
  )
}
describe.skipIf(!mysqlReachable)('MySQL', () => {
  const log = mysql.auditTable('my_audit')
  auditStoreContract('drizzle MySQL', () => ({
    store: auditStore(mysqlDb, log),
    transaction: rollingBack((fn) => (mysqlDb as never as typeof raw).transaction(fn)),
  }))
  it('records audited writes', async () => {
    const mysqlApp = createApp(silent).use(mysql.drizzle(mysqlDb as never, { audit: log }))
    await roundTrip(mysqlApp, mysql, mysqlBooks)
  })
})

const liteBooks = sqliteTable('lite_books', {
  id: liteInteger('id').primaryKey({ autoIncrement: true }),
  title: liteText('title').notNull(),
  pin: sqliteColumns.encrypted('pin'),
})
describe('SQLite', () => {
  const lite = sqliteClient(new BunSqlite(':memory:'))
  lite.run(sql`create table lite_audit (id text primary key, action text not null, actor_id text,
    api_key_id text, target_type text, target_id text, changes text, meta text, request_id text,
    ip text, tenant_id text, created_at integer not null)`)
  lite.run(
    sql`create table lite_books (id integer primary key autoincrement, title text not null, pin text)`,
  )
  const log = sqlite.auditTable('lite_audit')
  auditStoreContract('drizzle SQLite', () => ({
    store: auditStore(lite, log),
    // one connection: begin and end the transaction by hand, the handle is the client itself
    transaction: async (fn, rollback) => {
      lite.run(sql`begin`)
      await fn(lite)
      lite.run(rollback ? sql`rollback` : sql`commit`)
    },
  }))
  it('records audited writes', async () => {
    const liteApp = createApp(silent).use(sqlite.drizzle(database(lite), { audit: log }))
    await roundTrip(liteApp, sqlite, liteBooks)
  })
})

/** The three helpers on one table of any dialect. */
async function roundTrip(
  target: object,
  api: Pick<typeof sqlite, 'insertAudited' | 'updateAudited' | 'deleteAudited'>,
  table: typeof liteBooks | typeof mysqlBooks,
) {
  const books = table as typeof liteBooks
  await runWithContext(target as never, { user: { id: 'lib-1' } }, async () => {
    const [book] = await api.insertAudited(books, { title: 'Emma', pin: '1234' })
    const id = book?.id as number
    expect(book).toMatchObject({ title: 'Emma', pin: '1234' })
    await api.updateAudited(books, eq(books.id, id), { title: 'Dune', pin: '9999' })
    await expect(
      transaction(async () => {
        await api.updateAudited(books, eq(books.id, id), { title: 'Lost' })
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect(await api.deleteAudited(books, eq(books.id, id))).toHaveLength(1)
    const { data } = await audit.list({ target: { type: tableName(books), id }, allTenants: true })
    expect(data.map((e) => [e.action.split('.')[1], e.changes, e.actorId])).toEqual([
      ['deleted', { id: { from: id }, title: { from: 'Dune' }, pin: { from: R } }, 'lib-1'],
      ['updated', { title: { from: 'Emma', to: 'Dune' }, pin: { from: R, to: R } }, 'lib-1'],
      ['created', { id: { to: id }, title: { to: 'Emma' }, pin: { to: R } }, 'lib-1'],
    ] as never)
  })
}
const R = '[REDACTED]'
const tableName = (table: object) =>
  (table as { [key: symbol]: string })[Symbol.for('drizzle:Name')] as string

describe.skipIf(!reachable)('audited writes on Postgres', () => {
  beforeEach(async () => {
    await client`truncate au_log, au_books, au_members`
  })
  const entries = async (): Promise<AuditEntry[]> =>
    runWithContext(app, async () => (await audit.list()).data)
  const as = <T>(fn: () => Promise<T>) => runWithContext(app, { user: { id: 'lib-1' } }, fn)

  it('one entry per changed row, none for a row that stays the same', async () => {
    await as(async () => {
      await insertAudited(books, [{ title: 'Emma' }, { title: 'Dune', copies: 5 }])
      const changed = await updateAudited(
        books,
        sql`true`,
        { copies: 5 },
        { action: 'books.restocked' },
      )
      expect(changed).toHaveLength(2)
    })
    const log = await entries()
    expect(log.map((e) => e.action)).toEqual([
      'books.restocked',
      'au_books.created',
      'au_books.created',
    ])
    // updatedAt moved too, but that is what the entry's own time says
    expect(log[0]?.changes).toEqual({ copies: { from: 1, to: 5 } })
  })

  it('a rollback takes the entry away, and so does a failing write', async () => {
    await as(async () => {
      await insertAudited(books, { title: 'Emma' })
      await expect(
        transaction(async () => {
          await updateAudited(books, eq(books.title, 'Emma'), { copies: 2 })
          throw new Error('undo')
        }),
      ).rejects.toThrow('undo')
      await expect(insertAudited(books, { title: 'Emma' })).rejects.toThrow()
    })
    expect(await entries()).toHaveLength(1)
  })

  it('a change is undone when its entry cannot be written', async () => {
    await as(() => insertAudited(books, { title: 'Emma' }))
    await client`alter table au_log rename to au_log_gone`
    try {
      await expect(as(() => updateAudited(books, sql`true`, { copies: 9 }))).rejects.toThrow()
    } finally {
      await client`alter table au_log_gone rename to au_log`
    }
    expect((await db.select().from(books))[0]?.copies).toBe(1)
  })

  it('concurrent updates each record the value they replaced', async () => {
    await as(() => insertAudited(books, { title: 'Emma', copies: 0 }))
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        as(() => updateAudited(books, eq(books.title, 'Emma'), { copies: i + 1 })),
      ),
    )
    const log = (await entries()).filter((e) => e.action === 'au_books.updated')
    expect(log).toHaveLength(8)
    // every value was replaced exactly once, except the last one written
    const froms = log.map((e) => e.changes?.copies?.from as number)
    expect(new Set(froms).size).toBe(8)
    const [row] = await db.select().from(books)
    expect(froms).not.toContain(row?.copies as number)
  })

  it('soft delete sets deletedAt and leaves deleted rows alone', async () => {
    await as(async () => {
      await insertAudited(members, { id: 'm-1', name: 'Ann', phone: '+919876543210' })
      expect(
        await deleteAudited(members, eq(members.id, 'm-1'), { meta: { reason: 'moved' } }),
      ).toHaveLength(1)
      expect(await deleteAudited(members, eq(members.id, 'm-1'))).toHaveLength(0)
    })
    const [last] = await entries()
    expect(last).toMatchObject({ action: 'au_members.deleted', meta: { reason: 'moved' } })
    expect(Object.keys(last?.changes ?? {})).toEqual(['deletedAt'])
  })

  it('an encrypted column never reaches the log in plain text', async () => {
    await as(async () => {
      await insertAudited(members, { id: 'm-1', name: 'Ann', phone: '+919876543210' })
      await updateAudited(members, eq(members.id, 'm-1'), { phone: '+911111111111' })
      await deleteAudited(members, eq(members.id, 'm-1'))
    })
    const stored = JSON.stringify(await client`select * from au_log`)
    expect(stored).not.toContain('9876543210')
    expect(stored).not.toContain('1111111111')
    expect((await entries())[1]?.changes).toEqual({ phone: { from: R, to: R } })
  })

  it('updateVersioned({ audit: true }) records the change, and nothing for a stale one', async () => {
    await as(async () => {
      const [book] = await insertAudited(books, { title: 'Emma', shelfCode: 'S-1' })
      const row = { id: book?.id as number, version: 1 }
      const options = { audit: true, hide: ['shelfCode'], meta: { reason: 'typo' } } as const
      const next = await updateVersioned(books, row, { title: 'Dune', shelfCode: 'S-2' }, options)
      expect(next).toMatchObject({ title: 'Dune', version: 2 })
      await expect(updateVersioned(books, row, { title: 'Old' }, options)).rejects.toThrow(
        /changed by someone else/,
      )
    })
    const log = await entries()
    expect(log).toHaveLength(2)
    expect(log[0]).toMatchObject({
      action: 'au_books.updated',
      changes: { title: { from: 'Emma', to: 'Dune' }, shelfCode: { from: R, to: R } },
      meta: { reason: 'typo' },
    })
  })

  it('changes and meta are real jsonb, so SQL can look inside', async () => {
    await as(() => insertAudited(books, { title: 'Emma' }, { meta: { by: 'import' } }))
    const [row] =
      await client`select changes->'title'->>'to' as title, meta->>'by' as by from au_log`
    expect(row).toMatchObject({ title: 'Emma', by: 'import' })
  })

  it('refuses a missing condition, a changed key and a db that is not wrapped', async () => {
    await as(async () => {
      expect(updateAudited(books, undefined, { copies: 1 })).rejects.toThrow(/needs a condition/)
      expect(deleteAudited(books, undefined)).rejects.toThrow(/needs a condition/)
      expect(updateAudited(books, sql`true`, { id: 4 })).rejects.toThrow(/primary key/)
    })
    const bare = createApp(silent).use(drizzle(raw, { audit: auditLog }))
    await runWithContext(bare, async () => {
      await expect(insertAudited(books, { title: 'x' })).rejects.toThrow(/wrapped with database/)
    })
  })

  describe('resource({ audit: true })', () => {
    it('records create, update and delete with who did it, hidden columns redacted', async () => {
      const t = testApp(app)
      const call = async (method: string, path: string, body?: object) => {
        const res = await t.request(path, {
          method,
          user: 'lib-2',
          headers: { 'content-type': 'application/json', 'x-request-id': `req-${method}` },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
        return { status: res.status, data: res.status === 204 ? null : await res.json() }
      }
      const { data } = await call('POST', '/books', { title: 'Emma' })
      const { id } = data as { id: number }
      expect((await call('PATCH', `/books/${id}`, { title: 'Dune', version: 1 })).status).toBe(200)
      // refused writes leave nothing
      expect((await call('PATCH', `/books/${id}`, { title: 'Old', version: 1 })).status).toBe(409)
      expect((await call('PATCH', '/books/99999', { title: 'No', version: 1 })).status).toBe(404)
      await updateHidden(id)
      expect((await call('DELETE', `/books/${id}`)).status).toBe(204)
      const log = await entries()
      expect(log.map((e) => [e.action, e.actorId, e.requestId, e.target?.id])).toEqual([
        ['au_books.deleted', 'lib-2', 'req-DELETE', String(id)],
        ['au_books.updated', 'lib-2', 'req-PATCH', String(id)],
        ['au_books.created', 'lib-2', 'req-POST', String(id)],
      ])
      expect(log[1]?.changes).toEqual({ title: { from: 'Emma', to: 'Dune' } })
      expect(log[0]?.changes).toMatchObject({ title: { from: 'Dune' }, shelfCode: { from: R } })
      await t.stop()
    })
    const updateHidden = (id: number) =>
      client`update au_books set shelf_code = 'S-1' where id = ${id}`

    it('a soft-deleted row is recorded as deleted', async () => {
      const t = testApp(app)
      await as(() => insertAudited(members, { id: 'm-1', name: 'Ann' }))
      expect((await t.request('/members/m-1', { method: 'DELETE', user: 'lib-2' })).status).toBe(
        204,
      )
      expect((await entries())[0]).toMatchObject({
        action: 'au_members.deleted',
        changes: { deletedAt: { from: null } },
      })
      await t.stop()
    })
  })

  it("joins a rollback test's transaction", async () => {
    const t = testApp(app, { database: 'rollback' })
    await t.ready()
    await t.request('/books', {
      method: 'POST',
      user: 'lib-1',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Emma' }),
    })
    expect((await audit.list()).data).toHaveLength(1)
    await t.stop()
    expect((await client`select count(*)::int as n from au_log`)[0].n).toBe(0)
  })
})
