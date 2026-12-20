// The same checks as drivers.test.ts, mysql.test.ts and sqlite.test.ts, run against the hosted services
// themselves. Opt-in: each block runs only when its URL is set (see design/HOSTED-TESTS.md), and is
// skipped otherwise. Tables get a per-run prefix and are dropped afterwards, so a shared database is fine.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createClient } from '@libsql/client'
import { Pool as NeonPool, neonConfig } from '@neondatabase/serverless'
import { eq, getTableName } from 'drizzle-orm'
import { drizzle as libsql } from 'drizzle-orm/libsql'
import { int, mysqlTable, uniqueIndex, varchar } from 'drizzle-orm/mysql-core'
import { drizzle as mysql2 } from 'drizzle-orm/mysql2'
import { drizzle as neon } from 'drizzle-orm/neon-serverless'
import { drizzle as nodePg } from 'drizzle-orm/node-postgres'
import { drizzle as postgresJs } from 'drizzle-orm/postgres-js'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { createPool } from 'mysql2/promise'
import { Pool } from 'pg'
import postgres from 'postgres'
import { createApp, Database, database, transaction } from 'temenos'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { outboxTable as mysqlOutboxTable, drizzle as mysqlPlugin } from '../src/mysql'
import { outboxStore as mysqlOutboxStore } from '../src/mysql/outbox'
import { outboxTable as sqliteOutboxTable, drizzle as sqlitePlugin } from '../src/sqlite'
import { outboxStore as sqliteOutboxStore } from '../src/sqlite/outbox'
import { type AnyPgDb, describePgChecks } from './fixtures/pg-checks'

const env = (name: string) => process.env[name]?.trim() || undefined
const NEON = env('TEST_NEON_URL')
const SUPABASE = env('TEST_SUPABASE_URL')
const SUPABASE_POOLER = env('TEST_SUPABASE_POOLER_URL')
const PLANETSCALE_PG = env('TEST_PLANETSCALE_PG_URL')
const PLANETSCALE_PG_POOLER = env('TEST_PLANETSCALE_PG_POOLER_URL')
const PLANETSCALE_MYSQL = env('TEST_PLANETSCALE_MYSQL_URL')
const TURSO = env('TEST_TURSO_URL')
const TURSO_TOKEN = env('TEST_TURSO_AUTH_TOKEN')

const unset = Object.entries({
  TEST_NEON_URL: NEON,
  TEST_SUPABASE_URL: SUPABASE,
  TEST_SUPABASE_POOLER_URL: SUPABASE_POOLER,
  TEST_PLANETSCALE_PG_URL: PLANETSCALE_PG,
  TEST_PLANETSCALE_PG_POOLER_URL: PLANETSCALE_PG_POOLER,
  TEST_PLANETSCALE_MYSQL_URL: PLANETSCALE_MYSQL,
  TEST_TURSO_URL: TURSO,
})
  .filter(([, value]) => !value)
  .map(([name]) => name)
if (unset.length) console.info(`hosted database tests skipped, not set: ${unset.join(', ')}`)

/**
 * The shape of a connection string without its secrets, so a wrong one can be told apart in a CI log:
 * a pasted `[YOUR-PASSWORD]` placeholder, a pooler user without its `.project` suffix, a password
 * with characters that needed percent-encoding. Project ids are cut to their first 3 characters.
 */
const shapeOf = (url: string) => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return 'not a URL'
  }
  const cut = (value: string) => (value.length > 3 ? `${value.slice(0, 3)}…` : value)
  const [name, suffix] = decodeURIComponent(parsed.username).split('.', 2)
  const user = suffix === undefined ? name : `${name}.${cut(suffix)}`
  const host = parsed.hostname
    .split('.')
    .map((part) => (/^[a-z0-9]{16,}$/.test(part) ? cut(part) : part))
    .join('.')
  const raw = parsed.password
  let password: string
  try {
    password = decodeURIComponent(raw)
  } catch {
    password = raw
  }
  const notes = [
    `password ${password.length} chars`,
    /YOUR[-_]PASSWORD|^\[.*\]$/i.test(password) ? 'password is the placeholder' : '',
    /[@#/?]/.test(password) && raw === password ? 'password may need percent-encoding' : '',
    url.trim() !== url ? 'surrounding spaces' : '',
  ].filter(Boolean)
  return `user ${user || '(none)'}, host ${host}, port ${parsed.port || 'default'}, ${notes.join(', ')}`
}
for (const [name, value] of Object.entries({
  TEST_SUPABASE_URL: SUPABASE,
  TEST_SUPABASE_POOLER_URL: SUPABASE_POOLER,
  TEST_PLANETSCALE_PG_URL: PLANETSCALE_PG,
  TEST_PLANETSCALE_PG_POOLER_URL: PLANETSCALE_PG_POOLER,
})) {
  if (value) console.info(`${name}: ${shapeOf(value)}`)
}

/** A short per-run prefix, so two runs against one database never touch each other's tables. */
const run = `h${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`

/**
 * node-postgres reads `sslrootcert` as a file path, so PlanetScale's `sslrootcert=system` fails with
 * ENOENT. The system store is node-postgres' default anyway; `sslnegotiation` it does not know.
 */
const forNodePg = (url: string) => {
  const parsed = new URL(url)
  if (parsed.searchParams.get('sslrootcert') === 'system') parsed.searchParams.delete('sslrootcert')
  parsed.searchParams.delete('sslnegotiation')
  return parsed.toString()
}

// one admin pool per URL for the DDL, over plain TCP (Neon accepts that too)
const admins = new Map<string, Pool>()
const execOn = (url: string) => (statement: string) => {
  let admin = admins.get(url)
  if (!admin) {
    admin = new Pool({ connectionString: forNodePg(url), max: 1 })
    admins.set(url, admin)
  }
  return admin.query(statement)
}
afterAll(async () => {
  await Promise.all([...admins.values()].map((admin) => admin.end()))
})

const nodePgSuite = (label: string, url: string | undefined, prefix: string) =>
  describePgChecks({
    label,
    prefix: `${run}_${prefix}`,
    skip: !url,
    exec: execOn(url ?? ''),
    make(schema) {
      const pool = new Pool({ connectionString: forNodePg(url ?? ''), max: 10 })
      return { db: database(nodePg({ client: pool, schema })), close: () => pool.end() }
    },
  })

// ---- Neon -------------------------------------------------------------------------------------------

describePgChecks({
  label: 'Neon over its serverless driver (WebSocket Pool)',
  prefix: `${run}_neon`,
  skip: !NEON,
  exec: execOn(NEON ?? ''),
  make(schema) {
    // drivers.test.ts points these at a local proxy; the hosted service needs the defaults back
    neonConfig.webSocketConstructor = WebSocket
    neonConfig.useSecureWebSocket = true
    neonConfig.pipelineTLS = false
    neonConfig.pipelineConnect = 'password'
    neonConfig.wsProxy = (host) => `${host}/v2`
    const pool = new NeonPool({ connectionString: NEON })
    return {
      db: database(neon({ client: pool, schema })) as unknown as AnyPgDb,
      close: () => pool.end(),
    }
  },
})
nodePgSuite('Neon over node-postgres (TCP)', NEON, 'neontcp')

// ---- Supabase ---------------------------------------------------------------------------------------

nodePgSuite('Supabase over node-postgres (direct or session pooler)', SUPABASE, 'supa')
describePgChecks({
  label: 'Supabase transaction pooler over postgres.js (prepare: false)',
  prefix: `${run}_supapjs`,
  skip: !SUPABASE_POOLER,
  exec: execOn(SUPABASE_POOLER ?? ''),
  make(schema) {
    const client = postgres(SUPABASE_POOLER ?? '', { prepare: false, max: 10 })
    return {
      db: database(postgresJs({ client, schema })) as unknown as AnyPgDb,
      close: () => client.end(),
    }
  },
})
nodePgSuite('Supabase transaction pooler over node-postgres', SUPABASE_POOLER, 'supapool')

// ---- PlanetScale Postgres ---------------------------------------------------------------------------

nodePgSuite('PlanetScale Postgres over node-postgres (direct, 5432)', PLANETSCALE_PG, 'psp')
nodePgSuite(
  'PlanetScale Postgres through PgBouncer (6432) over node-postgres',
  PLANETSCALE_PG_POOLER,
  'psppool',
)

// ---- shared helpers for the MySQL and SQLite blocks -------------------------------------------------

const caught = (work: () => PromiseLike<unknown>) =>
  Promise.resolve(work()).then(
    () => undefined,
    (e: unknown) => e,
  )
const providerOf = async (app: { handle(r: Request): unknown }) => {
  await app.handle(new Request('http://localhost/none'))
  const found = getProvider(registryOf(app as never), Database)
  if (!found) throw new Error('no Database provider')
  return found
}

// ---- PlanetScale MySQL (Vitess) ---------------------------------------------------------------------

describe.skipIf(!PLANETSCALE_MYSQL)('PlanetScale MySQL over mysql2 (TLS)', () => {
  // bun runs a skipped block's body too, so nothing below may connect
  if (!PLANETSCALE_MYSQL) {
    it('not run', () => {})
    return
  }
  const p = `${run}_psm`
  const members = mysqlTable(
    `${p}_members`,
    {
      id: int('id').autoincrement().primaryKey(),
      email: varchar('email', { length: 190 }).notNull(),
      name: varchar('name', { length: 100 }).notNull(),
    },
    (table) => [uniqueIndex(`${p}_members_email_uq`).on(table.email)],
  )
  const loans = mysqlTable(`${p}_loans`, {
    id: int('id').autoincrement().primaryKey(),
    memberId: int('member_id')
      .notNull()
      .references(() => members.id),
  })
  const outbox = mysqlOutboxTable(`${p}_outbox`)
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(PLANETSCALE_MYSQL ?? '')
  const pool = createPool({
    uri: PLANETSCALE_MYSQL,
    connectionLimit: 10,
    // PlanetScale only takes TLS; a local URL (to try this file without an account) does not
    ...(local ? { allowPublicKeyRetrieval: true } : { ssl: { rejectUnauthorized: true } }),
  })
  const db = database(mysql2({ client: pool, schema: { members, loans }, mode: 'default' }))
  const app = createApp().use(mysqlPlugin(db, { outbox }))
  const tables = [`${p}_loans`, `${p}_members`, `${p}_outbox`]

  beforeAll(async () => {
    await pool.query(`drop table if exists ${tables.join(', ')}`)
    await pool.query(`create table ${p}_members (id int auto_increment primary key,
      email varchar(190) not null, name varchar(100) not null, unique key ${p}_members_email_uq (email))`)
    // needs "Allow foreign key constraints" in the PlanetScale database settings
    await pool.query(`create table ${p}_loans (id int auto_increment primary key, member_id int not null,
      constraint ${p}_loans_member_fk foreign key (member_id) references ${p}_members(id))`)
    await pool.query(`create table ${p}_outbox (
      id varchar(64) primary key, name varchar(255) not null, payload json not null, request_id varchar(255), user_id varchar(255),
      created_at datetime(3) not null default (utc_timestamp(3)), attempts int not null default 0,
      next_attempt_at datetime(3) not null default (utc_timestamp(3)), locked_until datetime(3), delivered_at datetime(3),
      failed_at datetime(3), last_error text, done json not null default (json_array()), key ${p}_outbox_due_idx (next_attempt_at))`)
  })
  afterAll(async () => {
    await pool.query(`drop table if exists ${tables.join(', ')}`).catch(() => undefined)
    await pool.end()
  })
  beforeEach(async () => {
    await pool.query(`delete from ${p}_loans`)
    await pool.query(`delete from ${p}_members`)
    await pool.query(`delete from ${p}_outbox`)
  })

  it('commits, rolls back on a throw, and a nested transaction is a savepoint', async () => {
    const provider = await providerOf(app)
    await expect(provider.ping()).resolves.toBeUndefined()
    await provider
      .transaction(async (tx) => {
        await (tx as typeof db).insert(members).values({ email: 'gone@example.com', name: 'Gone' })
        throw new Error('rollback')
      })
      .catch(() => undefined)
    expect(await db.select().from(members)).toHaveLength(0)
    const nested = createApp()
      .use(mysqlPlugin(db))
      .get('/nest', () =>
        transaction(async () => {
          await db.insert(members).values({ email: 'outer@example.com', name: 'Outer' })
          await transaction(async () => {
            await db.insert(members).values({ email: 'inner@example.com', name: 'Inner' })
            throw new Error('inner fails')
          }).catch(() => {})
          return 'ok'
        }),
      )
    expect((await nested.handle(new Request('http://localhost/nest'))).status).toBe(200)
    expect((await db.select().from(members)).map((m) => m.email)).toEqual(['outer@example.com'])
  })

  it('classifies unique, foreign key (both ways) and not-null, naming schema properties', async () => {
    const { classify } = await providerOf(app)
    await db.insert(members).values({ email: 'a@example.com', name: 'A' })
    const [first] = await db.select().from(members)
    await db.insert(loans).values({ memberId: first?.id ?? 0 })
    expect(
      classify?.(
        await caught(() => db.insert(members).values({ email: 'a@example.com', name: 'B' })),
      ),
    ).toMatchObject({ kind: 'unique', fields: ['email'] })
    expect(
      classify?.(await caught(() => db.insert(loans).values({ memberId: 999_999 }))),
    ).toMatchObject({ kind: 'foreign-key', fields: ['memberId'] })
    expect(
      classify?.(await caught(() => db.delete(members).where(eq(members.id, first?.id ?? 0)))),
    ).toMatchObject({ kind: 'foreign-key', referenced: true })
    expect(
      classify?.(
        await caught(() => db.insert(members).values({ email: null as never, name: 'C' })),
      ),
    ).toMatchObject({ kind: 'not-null', fields: ['email'] })
    expect(classify?.(new Error('boom'))).toBeUndefined()
  })

  it('the cron lock (GET_LOCK) lets one holder run and frees the lock afterwards', async () => {
    const { tryLock } = await providerOf(app)
    if (!tryLock) throw new Error('no tryLock')
    const key = `${p}-k`
    const first = tryLock(key, () => Bun.sleep(300))
    await Bun.sleep(150)
    expect(await tryLock(key, async () => {})).toBe(false)
    expect(await first).toBe(true)
    expect(await tryLock(key, async () => {})).toBe(true)
  })

  it('the outbox writes in a transaction and claims an event once (SKIP LOCKED)', async () => {
    const store = mysqlOutboxStore(db, outbox)
    const entry = {
      id: 'a',
      name: 'loan.created',
      payload: { loanId: 'a' },
      requestId: 'r',
      userId: 'u',
    }
    await db.transaction(async (tx) => {
      await store.write(tx, entry)
    })
    const claims = await Promise.all([
      store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
      store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
    ])
    expect(claims.flat()).toHaveLength(1)
    expect(claims.flat()[0]).toMatchObject({ id: 'a', attempts: 1, payload: { loanId: 'a' } })
  })
})

// ---- Turso (remote libsql) --------------------------------------------------------------------------

describe.skipIf(!TURSO)('Turso over @libsql/client (remote)', () => {
  // bun runs a skipped block's body too, so nothing below may connect
  if (!TURSO) {
    it('not run', () => {})
    return
  }
  const p = `${run}_turso`
  const members = sqliteTable(`${p}_members`, {
    id: integer('id').primaryKey({ autoIncrement: true }),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
  })
  const loans = sqliteTable(`${p}_loans`, {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id')
      .notNull()
      .references(() => members.id),
  })
  const outbox = sqliteOutboxTable(`${p}_outbox`)
  const client = createClient({
    url: TURSO,
    ...(TURSO_TOKEN ? { authToken: TURSO_TOKEN } : {}),
  })
  const db = database(libsql(client, { schema: { members, loans } }))
  const app = createApp().use(sqlitePlugin(db, { outbox }))
  const drop = async () => {
    for (const table of [loans, members, outbox]) {
      await client.execute(`drop table if exists ${getTableName(table)}`)
    }
  }

  beforeAll(async () => {
    await drop()
    await client.execute(`create table ${p}_members (id integer primary key autoincrement,
      email text not null unique, name text not null)`)
    await client.execute(`create table ${p}_loans (id integer primary key autoincrement,
      member_id integer not null references ${p}_members(id))`)
    await client.execute(`create table ${p}_outbox (id text primary key, name text not null, payload text not null,
      request_id text, user_id text,
      created_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), attempts integer not null default 0,
      next_attempt_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), locked_until integer,
      delivered_at integer, failed_at integer, last_error text, done text not null default '[]')`)
  })
  afterAll(async () => {
    await drop().catch(() => undefined)
    client.close()
  })
  beforeEach(async () => {
    for (const table of [loans, members, outbox]) {
      await client.execute(`delete from ${getTableName(table)}`)
    }
  })

  it('commits, rolls back on a throw, and a nested transaction is a savepoint', async () => {
    const provider = await providerOf(app)
    await expect(provider.ping()).resolves.toBeUndefined()
    await provider
      .transaction(async (tx) => {
        await (tx as typeof db).insert(members).values({ email: 'gone@example.com', name: 'Gone' })
        throw new Error('rollback')
      })
      .catch(() => undefined)
    expect(await db.select().from(members)).toHaveLength(0)
    await provider.transaction(async (outer) => {
      await (outer as typeof db).insert(members).values({ email: 'outer@example.com', name: 'O' })
      await provider
        .transaction(async (inner) => {
          await (inner as typeof db).insert(members).values({ email: 'in@example.com', name: 'I' })
          throw new Error('inner fails')
        }, outer)
        .catch(() => undefined)
    })
    expect((await db.select().from(members)).map((m) => m.email)).toEqual(['outer@example.com'])
  })

  it('enforces foreign keys and classifies unique, not-null and foreign-key errors', async () => {
    const { classify } = await providerOf(app)
    await db.insert(members).values({ email: 'a@example.com', name: 'A' })
    expect(
      classify?.(
        await caught(() => db.insert(members).values({ email: 'a@example.com', name: 'B' })),
      ),
    ).toEqual({ kind: 'unique', fields: ['email'] })
    expect(
      classify?.(
        await caught(() => db.insert(members).values({ email: null as never, name: 'B' })),
      ),
    ).toEqual({ kind: 'not-null', fields: ['email'] })
    // SQLite leaves foreign keys off unless each connection asks; the plugin asks once at setup
    const missing = await caught(() => db.insert(loans).values({ memberId: 999 }))
    expect(missing).toBeDefined()
    expect(classify?.(missing)).toEqual({ kind: 'foreign-key' })
    expect(classify?.(new Error('boom'))).toBeUndefined()
  })

  it('a remote server needs no local queue: two transactions overlap', async () => {
    const provider = await providerOf(app)
    let inside = 0
    let most = 0
    const work = (n: number) =>
      provider.transaction(async (tx) => {
        inside++
        most = Math.max(most, inside)
        await (tx as typeof db).select().from(members)
        await Bun.sleep(200)
        inside--
        return n
      })
    expect(await Promise.all([work(1), work(2)])).toEqual([1, 2])
    // a local file queues (most === 1); only assert overlap against a real server
    if (!TURSO?.startsWith('file:')) expect(most).toBe(2)
  })

  it('the outbox writes in a transaction and claims an event once', async () => {
    const store = sqliteOutboxStore(db, outbox)
    const entry = {
      id: 'a',
      name: 'loan.created',
      payload: { loanId: 'a' },
      requestId: 'r',
      userId: 'u',
    }
    const provider = await providerOf(app)
    await provider.transaction(async (tx) => {
      await store.write(tx, entry)
    })
    const claims = await Promise.all([
      store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
      store.claim({ names: ['loan.created'], limit: 5, leaseMs: 60_000 }),
    ])
    expect(claims.flat()).toHaveLength(1)
    expect(claims.flat()[0]).toMatchObject({ id: 'a', attempts: 1, payload: { loanId: 'a' } })
  })
})
