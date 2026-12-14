// The plugin takes any Drizzle Postgres client. This runs the same checks over the drivers an app can
// choose: Bun's SQL, node-postgres (Supabase, RDS, most hosts), postgres.js and Neon's serverless driver
// (over a local WebSocket proxy, the way Neon connects).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { Pool as NeonPool, neonConfig } from '@neondatabase/serverless'
import { SQL } from 'bun'
import { eq, sql } from 'drizzle-orm'
import { drizzle as bunSql } from 'drizzle-orm/bun-sql'
import { drizzle as neon } from 'drizzle-orm/neon-serverless'
import { drizzle as nodePg } from 'drizzle-orm/node-postgres'
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core'
import { drizzle as postgresJs } from 'drizzle-orm/postgres-js'
import { Pool } from 'pg'
import postgres from 'postgres'
import { createApp, Database, database, transaction } from 'temenos'
import ws from 'ws'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { drizzle, outboxTable } from '../src'
import { outboxStore } from '../src/outbox'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const WS_PROXY = process.env.TEST_WSPROXY ?? 'localhost:15430/v1'

const members = pgTable('drv_members', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
})
const loans = pgTable('drv_loans', {
  id: serial('id').primaryKey(),
  memberId: integer('member_id')
    .notNull()
    .references(() => members.id),
})
const outbox = outboxTable('drv_outbox')
const schema = { members, loans }

const wsReachable = await fetch(`http://${WS_PROXY.replace(/\/v1$/, '')}/`).then(
  () => true,
  () => false,
)

interface Driver {
  name: string
  skip?: boolean
  make(): { db: ReturnType<typeof database<ReturnType<typeof nodePg>>>; close(): Promise<void> }
}
// each driver's own client type is wrapped by database(); the plugin only needs transaction() and execute()
type AnyDb = ReturnType<typeof nodePg<typeof schema>>

const drivers: Driver[] = [
  {
    name: 'bun-sql',
    make() {
      const client = new SQL(URL)
      return {
        db: database(bunSql({ client, schema })) as unknown as AnyDb,
        close: () => client.close(),
      }
    },
  },
  {
    name: 'node-postgres (Supabase and most hosts)',
    make() {
      const pool = new Pool({ connectionString: URL })
      return { db: database(nodePg({ client: pool, schema })), close: () => pool.end() }
    },
  },
  {
    name: 'postgres.js',
    make() {
      const client = postgres(URL, { max: 5 })
      return {
        db: database(postgresJs({ client, schema })) as unknown as AnyDb,
        close: () => client.end(),
      }
    },
  },
  {
    name: 'Neon serverless (WebSocket)',
    skip: !wsReachable,
    make() {
      neonConfig.webSocketConstructor = ws
      neonConfig.useSecureWebSocket = false
      neonConfig.pipelineTLS = false
      neonConfig.pipelineConnect = false
      neonConfig.wsProxy = () => WS_PROXY
      const pool = new NeonPool({ connectionString: URL })
      return {
        db: database(neon({ client: pool, schema })) as unknown as AnyDb,
        close: () => pool.end(),
      }
    },
  },
]
if (!wsReachable) console.warn('Neon driver tests skipped: run `docker compose up -d wsproxy`')

const admin = new SQL(URL)
const reachable = await admin`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('driver tests skipped: run `docker compose up -d postgres`')

beforeAll(async () => {
  if (!reachable) return
  await admin`drop table if exists drv_loans, drv_members, drv_outbox`
  await admin`create table drv_members (id serial primary key, email text not null unique, display_name text not null)`
  await admin`create table drv_loans (id serial primary key, member_id int not null references drv_members(id))`
  await admin`create table drv_outbox (
    id text primary key, name text not null, payload jsonb not null, request_id text, user_id text,
    created_at timestamptz not null default now(), attempts integer not null default 0,
    next_attempt_at timestamptz not null default now(), locked_until timestamptz,
    delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]')`
})
afterAll(async () => {
  if (reachable) await admin`drop table if exists drv_loans, drv_members, drv_outbox`
  await admin.close()
})

const caught = (work: () => PromiseLike<unknown>) =>
  Promise.resolve(work()).then(
    () => undefined,
    (e: unknown) => e,
  )

for (const driver of drivers) {
  describe.skipIf(!reachable || !!driver.skip)(`@temenosjs/drizzle over ${driver.name}`, () => {
    const { db, close } = driver.make()
    const app = createApp().use(drizzle(db, { outbox }))
    const provider = async () => {
      await app.handle(new Request('http://localhost/none'))
      const found = getProvider(registryOf(app), Database)
      if (!found) throw new Error('no Database provider')
      return found
    }
    afterAll(close)
    beforeEach(async () => {
      await admin`truncate drv_loans, drv_members, drv_outbox restart identity cascade`
    })

    it('ping and transaction work; a throw rolls back, and savepoints keep the outer work', async () => {
      const p = await provider()
      await expect(p.ping()).resolves.toBeUndefined()
      const failing = createApp()
        .use(drizzle(db))
        .get('/bad', () =>
          transaction(async () => {
            await db.insert(members).values({ email: 'gone@example.com', displayName: 'Gone' })
            throw new Error('rollback')
          }),
        )
      expect((await failing.handle(new Request('http://localhost/bad'))).status).toBe(500)
      expect(await db.select().from(members)).toHaveLength(0)

      const nested = createApp()
        .use(drizzle(db))
        .get('/nest', () =>
          transaction(async () => {
            await db.insert(members).values({ email: 'outer@example.com', displayName: 'Outer' })
            await transaction(async () => {
              await db.insert(members).values({ email: 'inner@example.com', displayName: 'Inner' })
              throw new Error('inner fails')
            }).catch(() => {})
            return 'ok'
          }),
        )
      expect((await nested.handle(new Request('http://localhost/nest'))).status).toBe(200)
      expect((await db.select().from(members)).map((m) => m.email)).toEqual(['outer@example.com'])
    })

    it('classifies unique, foreign key (both ways) and not-null, naming schema properties', async () => {
      const { classify } = await provider()
      await db.insert(members).values({ email: 'a@example.com', displayName: 'A' })
      await db.insert(loans).values({ memberId: 1 })
      expect(
        classify?.(
          await caught(() =>
            db.insert(members).values({ email: 'a@example.com', displayName: 'B' }),
          ),
        ),
      ).toEqual({ kind: 'unique', constraint: 'drv_members_email_key', fields: ['email'] })
      expect(
        classify?.(await caught(() => db.insert(loans).values({ memberId: 9 }))),
      ).toMatchObject({
        kind: 'foreign-key',
        fields: ['memberId'],
      })
      expect(
        classify?.(await caught(() => db.delete(members).where(eq(members.id, 1)))),
      ).toMatchObject({
        kind: 'foreign-key',
        referenced: true,
      })
      expect(
        classify?.(
          await caught(() =>
            db.execute(sql`insert into drv_members (email, display_name) values ('x', null)`),
          ),
        ),
      ).toMatchObject({ kind: 'not-null', fields: ['displayName'] })
      expect(classify?.(new Error('boom'))).toBeUndefined()
    })

    it('the cron lock lets one holder run and frees the lock afterwards', async () => {
      const { tryLock } = await provider()
      if (!tryLock) throw new Error('no tryLock')
      const first = tryLock('drv-k', () => Bun.sleep(150))
      await Bun.sleep(50)
      expect(await tryLock('drv-k', async () => {})).toBe(false)
      expect(await first).toBe(true)
      expect(await tryLock('drv-k', async () => {})).toBe(true)
    })

    it('the outbox writes in a transaction and claims an event once', async () => {
      const store = outboxStore(db, outbox)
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
      expect(claims.flat()[0]).toMatchObject({
        id: 'a',
        attempts: 1,
        payload: { loanId: 'a' },
        done: [],
      })
    })
  })
}

describe('a driver that cannot hold a transaction', () => {
  it('neon-http says which driver to use instead of its bare message', async () => {
    const stub = {
      transaction: () => Promise.reject(new Error('No transactions support in neon-http driver')),
      execute: async () => [],
    }
    const app = createApp()
      .use(drizzle(stub as never))
      .get('/tx', () => transaction(async () => 'never'))
    const res = await app.handle(new Request('http://localhost/tx'))
    expect(res.status).toBe(500)
    let message = ''
    try {
      await getProvider(registryOf(app), Database)?.transaction(async () => 1)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain("'drizzle-orm/neon-serverless'")
  })
})
