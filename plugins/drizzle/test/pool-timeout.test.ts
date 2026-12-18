// ADR-132: the pool's figures on /metrics, and a statement timeout or a wait for a connection
// answering 503 DATABASE_TIMEOUT, over the real drivers.
import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { sql } from 'drizzle-orm'
import { drizzle as bunSql } from 'drizzle-orm/bun-sql'
import { drizzle as mysql2 } from 'drizzle-orm/mysql2'
import { drizzle as nodePg } from 'drizzle-orm/node-postgres'
import { drizzle as postgresJs } from 'drizzle-orm/postgres-js'
import { createPool } from 'mysql2/promise'
import { Pool } from 'pg'
import postgres from 'postgres'
import { createApp, Database, type DatabaseProvider, database, routes } from 'temenos'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { drizzle } from '../src'
import { drizzle as mysqlPlugin } from '../src/mysql'
import { mysqlTimeout } from '../src/mysql/classify'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const MYSQL_URL =
  process.env.TEST_MYSQL_URL ?? 'mysql://temenos:temenos@127.0.0.1:13069/temenos_test'

const admin = new SQL(URL)
const reachable = await admin`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('pool and timeout tests skipped: run `docker compose up -d postgres`')
const closing: Array<() => Promise<unknown>> = [() => admin.close()]
afterAll(async () => {
  for (const close of closing) await close().catch(() => {})
})

const quiet = { logger: { level: 'silent' as const }, security: { rateLimit: false as const } }

type AnyDb = { execute(query: ReturnType<typeof sql>): PromiseLike<unknown> }

/** An app whose GET /slow runs `pg_sleep` for longer than the statement timeout of the connection. */
function appOf(db: AnyDb, plugin = drizzle(db as never)) {
  return createApp({ ...quiet, ops: { metrics: true } })
    .use(plugin)
    .use(
      routes('/slow', { public: true }).get('/', async () => {
        await db.execute(sql`select pg_sleep(1)`)
        return 'done'
      }),
    )
}

async function providerOf(app: ReturnType<typeof appOf>): Promise<DatabaseProvider> {
  await app.handle(new Request('http://localhost/none'))
  const provider = getProvider(registryOf(app), Database)
  if (!provider) throw new Error('no Database provider')
  return provider
}

const scrape = async (app: ReturnType<typeof appOf>) =>
  (await app.handle(new Request('http://localhost/metrics'))).text()

describe.skipIf(!reachable)('@temenosjs/drizzle: statement timeout (ADR-132)', () => {
  const drivers: Array<[string, () => AnyDb]> = [
    [
      'bun-sql',
      () => {
        const client = new SQL({ url: URL, max: 2, connection: { statement_timeout: 100 } })
        closing.push(() => client.close())
        return database(bunSql({ client }))
      },
    ],
    [
      'node-postgres',
      () => {
        const pool = new Pool({ connectionString: URL, max: 2, statement_timeout: 100 })
        closing.push(() => pool.end())
        return database(nodePg({ client: pool }))
      },
    ],
    [
      'postgres.js',
      () => {
        const client = postgres(URL, { max: 2, connection: { statement_timeout: 100 } })
        closing.push(() => client.end())
        return database(postgresJs({ client })) as unknown as AnyDb
      },
    ],
  ]
  for (const [name, make] of drivers) {
    it(`${name}: a statement past the timeout answers 503 DATABASE_TIMEOUT and is counted`, async () => {
      const app = appOf(make())
      const res = await app.handle(new Request('http://localhost/slow'))
      expect(res.status).toBe(503)
      expect(((await res.json()) as { code: string }).code).toBe('DATABASE_TIMEOUT')
      expect(await scrape(app)).toContain('temenos_db_timeouts_total{kind="statement"} 1')
    })
  }

  it('node-postgres: no free connection in time is a connection timeout', async () => {
    const pool = new Pool({ connectionString: URL, max: 1, connectionTimeoutMillis: 50 })
    closing.push(() => pool.end())
    const db = database(nodePg({ client: pool }))
    const app = appOf(db)
    const provider = await providerOf(app)
    const held = await pool.connect()
    try {
      const error = await db.execute(sql`select 1`).then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(provider.timeout?.(error)).toBe('connection')
    } finally {
      held.release()
    }
  })

  it('anything else is not a timeout', async () => {
    const client = new SQL({ url: URL, max: 1 })
    closing.push(() => client.close())
    const db = database(bunSql({ client }))
    const provider = await providerOf(appOf(db))
    const error = await db.execute(sql`select * from no_such_table`).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(provider.timeout?.(error)).toBeUndefined()
  })
})

describe.skipIf(!reachable)("@temenosjs/drizzle: the pool's figures (ADR-132)", () => {
  it("node-postgres: open, idle, waiting and max, from the pool's own counters", async () => {
    const pool = new Pool({ connectionString: URL, max: 3 })
    closing.push(() => pool.end())
    const app = appOf(database(nodePg({ client: pool })))
    const provider = await providerOf(app)
    const held = await pool.connect()
    const second = await pool.connect()
    second.release()
    try {
      expect(provider.pool?.()).toEqual({ open: 2, idle: 1, waiting: 0, max: 3 })
      const text = await scrape(app)
      expect(text).toContain('temenos_db_pool_max 3')
      expect(text).toContain('temenos_db_pool_connections{state="busy"} 1')
      expect(text).toContain('temenos_db_pool_connections{state="idle"} 1')
      expect(text).toContain('temenos_db_pool_waiting 0')
    } finally {
      held.release()
    }
  })

  it("Bun's SQL and postgres.js: only max, which is all they tell", async () => {
    const client = new SQL({ url: URL, max: 7 })
    closing.push(() => client.close())
    const bun = await providerOf(appOf(database(bunSql({ client }))))
    expect(bun.pool?.()).toEqual({ max: 7 })

    const pjs = postgres(URL, { max: 4 })
    closing.push(() => pjs.end())
    const app = appOf(database(postgresJs({ client: pjs })) as unknown as AnyDb)
    expect((await providerOf(app)).pool?.()).toEqual({ max: 4 })
  })
})

// a local test database with a throwaway password, as in fixtures/mysql.ts
const mysqlPool = createPool({ uri: MYSQL_URL, connectionLimit: 3, allowPublicKeyRetrieval: true })
const mysqlReachable = await mysqlPool.query('select 1').then(
  () => true,
  () => false,
)
if (!mysqlReachable) console.warn('MySQL pool tests skipped: run `docker compose up -d mysql`')
closing.push(() => mysqlPool.end())

describe.skipIf(!mysqlReachable)('@temenosjs/drizzle/mysql: pool and timeouts (ADR-132)', () => {
  it("mysql2: open, idle, waiting and the connection limit, from the pool's queues", async () => {
    const db = database(mysql2({ client: mysqlPool, mode: 'default' }))
    const app = createApp(quiet).use(mysqlPlugin(db as never))
    await app.handle(new Request('http://localhost/none'))
    const provider = getProvider(registryOf(app), Database) as DatabaseProvider
    const held = await mysqlPool.getConnection()
    try {
      const figures = provider.pool?.()
      expect(figures?.max).toBe(3)
      expect(figures?.waiting).toBe(0)
      expect((figures?.open ?? 0) - (figures?.idle ?? 0)).toBe(1)
    } finally {
      held.release()
    }
  })

  it('max_execution_time and lock waits are statement timeouts', async () => {
    const held = await mysqlPool.getConnection()
    try {
      await held.query('set session max_execution_time = 1')
      const error = await held
        .query(
          'select count(*) from information_schema.columns a, information_schema.columns b, information_schema.columns c',
        )
        .then(
          () => undefined,
          (e: unknown) => e,
        )
      expect(mysqlTimeout(error)).toBe('statement')
    } finally {
      await held.query('set session max_execution_time = 0')
      held.release()
    }
    expect(mysqlTimeout({ errno: 1205 })).toBe('statement')
    expect(mysqlTimeout({ errno: 1062 })).toBeUndefined()
  })
})
