// ADR-159: notifications in tables, per dialect, and notify() inside transaction().
import { Database as BunSqlite } from 'bun:sqlite'
import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { sql } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import { getTableConfig as mysqlConfig } from 'drizzle-orm/mysql-core'
import { type AnyPgTable, getTableConfig as pgConfig } from 'drizzle-orm/pg-core'
import { getTableConfig as sqliteConfig } from 'drizzle-orm/sqlite-core'
import {
  createApp,
  database,
  defineNotification,
  notifications,
  notify,
  runWithContext,
  t,
  transaction,
} from 'temenos'
import { testApp } from 'temenos/testing'
import { notificationStoreContract } from 'temenos/testing/contracts'
import { drizzle, notificationTables, outboxTable } from '../src'
import { mysqlNotifications, notificationTables as mysqlTables } from '../src/mysql/notifications'
import { postgresNotifications } from '../src/notifications'
import {
  sqliteNotifications,
  notificationTables as sqliteTables,
} from '../src/sqlite/notifications'
import { db as mysqlDb, pool } from './fixtures/mysql'

const SCHEMA = 'notification_tests'
const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
// a schema of its own: the tables have fixed names
const admin = new SQL(URL)
const reachable = await admin`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('notification tests skipped: run `docker compose up -d postgres`')
const mysqlReachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
const client = new SQL({ url: URL, connection: { search_path: SCHEMA } } as never)
const raw = drizzleClient({ client })
const db = database(raw)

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

/** `create table` statements from the Drizzle tables themselves, so the test cannot drift from them. */
type Config = {
  name: string
  columns: { name: string; notNull: boolean; primary: boolean; getSQLType(): string }[]
  indexes: { config: { name: string; unique: boolean; columns: unknown[] } }[]
  primaryKeys: { columns: { name: string }[] }[]
}
function ddl(config: Config): string[] {
  const parts = config.columns.map(
    (c) =>
      `${c.name} ${c.getSQLType()}${c.primary ? ' primary key' : ''}${c.notNull && !c.primary ? ' not null' : ''}`,
  )
  for (const key of config.primaryKeys) {
    parts.push(`primary key (${key.columns.map((c) => c.name).join(', ')})`)
  }
  return [
    `create table ${config.name} (${parts.join(', ')})`,
    ...config.indexes.map(
      ({ config: i }) =>
        `create ${i.unique ? 'unique ' : ''}index ${i.name} on ${config.name} (${(i.columns as { name: string }[]).map((c) => c.name).join(', ')})`,
    ),
  ]
}
const statements = (tables: object, read: (table: never) => unknown) =>
  Object.values(tables).flatMap((table) => ddl(read(table as never) as Config))

const tables = notificationTables()
const mysql = mysqlTables()
const MYSQL_NAMES = 'notifications, notification_preferences, push_devices'

afterAll(async () => {
  if (reachable) await admin.unsafe(`drop schema if exists ${SCHEMA} cascade`)
  await client.close()
  await admin.close()
  if (mysqlReachable) await pool.query(`drop table if exists ${MYSQL_NAMES}`)
})

if (reachable) {
  await admin.unsafe(`drop schema if exists ${SCHEMA} cascade`)
  await admin.unsafe(`create schema ${SCHEMA}`)
  const outbox = outboxTable() as AnyPgTable
  for (const statement of statements({ ...tables, outbox }, pgConfig)) {
    await client.unsafe(
      statement
        .replace('attempts integer not null', 'attempts integer not null default 0')
        .replace('done jsonb not null', "done jsonb not null default '[]'")
        .replaceAll(
          /(created_at|next_attempt_at) (timestamp[^,]*) not null/g,
          '$1 $2 not null default now()',
        ),
    )
  }
}
describe.skipIf(!reachable)('Postgres', () => {
  notificationStoreContract('drizzle Postgres', () => ({
    store: postgresNotifications(raw as never, tables),
    transaction: rollingBack((fn) => raw.transaction(fn)),
  }))
})

if (mysqlReachable) {
  await pool.query(`drop table if exists ${MYSQL_NAMES}`)
  for (const statement of statements(mysql, mysqlConfig)) await pool.query(statement)
}
describe.skipIf(!mysqlReachable)('MySQL', () => {
  notificationStoreContract('drizzle MySQL', () => ({
    store: mysqlNotifications(mysqlDb as never, mysql),
    transaction: rollingBack((fn) => (mysqlDb as never as typeof raw).transaction(fn)),
  }))
})

const lite = sqliteClient(new BunSqlite(':memory:'))
for (const statement of statements(sqliteTables(), sqliteConfig)) lite.run(sql.raw(statement))
notificationStoreContract('drizzle SQLite', () => ({
  store: sqliteNotifications(lite, sqliteTables()),
  // one connection: begin and end the transaction by hand, the handle is the client itself
  transaction: async (fn, rollback) => {
    lite.run(sql`begin`)
    await fn(lite)
    lite.run(rollback ? sql`rollback` : sql`commit`)
  },
}))

describe.skipIf(!reachable).each([
  ['with an outbox', true],
  ['without an outbox', false],
])('notify() on Postgres, %s', (_name, withOutbox) => {
  const LoanDue = defineNotification('loan-due', {
    data: t.Object({ title: t.String() }),
    title: (d) => `"${d.title}" is due`,
    channels: { inApp: true, email: true },
  })
  const ada = { id: 'ada', email: 'ada@example.com' }
  const start = () =>
    testApp(
      createApp({ logger: { level: 'silent' } })
        .use(
          drizzle(db, {
            notifications: tables,
            ...(withOutbox && { outbox: outboxTable() }),
          }),
        )
        .use(notifications({ types: [LoanDue], prefix: '/me/notifications' })),
    )
  const count = async (test: ReturnType<typeof start>, user: string) => {
    const res = await test.request('/me/notifications', { user })
    return ((await res.json()) as { meta: { unread: number } }).meta.unread
  }

  it('is part of the transaction: a rollback stores and sends nothing', async () => {
    const test = start()
    const user = { ...ada, id: `ada-${crypto.randomUUID()}` }
    try {
      await test.ready()
      await runWithContext(test as never, async () => {
        await transaction(async () => {
          await notify(user, LoanDue, { title: 'Dune' })
          throw new Rollback()
        }).catch(() => {})
      })
      await test.events.flush()
      expect(test.queue.scheduled('notification-send')).toHaveLength(0)
      expect(await count(test, user.id)).toBe(0)

      await runWithContext(test as never, () =>
        transaction(async () => {
          await notify(user, LoanDue, { title: 'Emma' })
          expect(test.queue.scheduled('notification-send')).toHaveLength(0) // after the commit
        }),
      )
      await test.events.flush()
      await test.queue.run('notification-send')
      expect(test.mail.sent.map((m) => m.subject)).toEqual(['"Emma" is due'])
      expect(await count(test, user.id)).toBe(1)
    } finally {
      await test.stop()
    }
  })

  it('sends once when two instances notify with the same key at the same time', async () => {
    const test = start()
    const user = { ...ada, id: `ada-${crypto.randomUUID()}` }
    try {
      await test.ready()
      await Promise.all(
        Array.from({ length: 5 }, () =>
          runWithContext(test as never, () =>
            notify(user, LoanDue, { title: 'Dune' }, { key: 'due:1' }),
          ),
        ),
      )
      await test.events.flush()
      await test.queue.run('notification-send')
      expect(test.mail.sent).toHaveLength(1)
      expect(await count(test, user.id)).toBe(1)
    } finally {
      await test.stop()
    }
  })
})
