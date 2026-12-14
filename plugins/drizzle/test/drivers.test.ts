// The plugin takes any Drizzle Postgres client. This runs the same checks over the drivers an app can
// choose: Bun's SQL, node-postgres (Supabase, RDS, most hosts), postgres.js and Neon's serverless driver
// (over a local WebSocket proxy, the way Neon connects). hosted.test.ts runs them on the hosted services.
import { afterAll, describe, expect, it } from 'bun:test'
import { Pool as NeonPool, neonConfig } from '@neondatabase/serverless'
import { SQL } from 'bun'
import { drizzle as bunSql } from 'drizzle-orm/bun-sql'
import { drizzle as neon } from 'drizzle-orm/neon-serverless'
import { drizzle as nodePg } from 'drizzle-orm/node-postgres'
import { drizzle as postgresJs } from 'drizzle-orm/postgres-js'
import { Pool } from 'pg'
import postgres from 'postgres'
import { createApp, Database, database, transaction } from 'temenos'
import ws from 'ws'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { drizzle } from '../src'
import { type AnyPgDb, describePgChecks, type PgSchema } from './fixtures/pg-checks'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const WS_PROXY = process.env.TEST_WSPROXY ?? 'localhost:15430/v1'

const wsReachable = await fetch(`http://${WS_PROXY.replace(/\/v1$/, '')}/`).then(
  () => true,
  () => false,
)
if (!wsReachable) console.warn('Neon driver tests skipped: run `docker compose up -d wsproxy`')

const admin = new SQL(URL)
const reachable = await admin`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('driver tests skipped: run `docker compose up -d postgres`')

afterAll(() => admin.close())

interface Driver {
  name: string
  prefix: string
  skip?: boolean
  make(schema: PgSchema): { db: AnyPgDb; close(): Promise<void> }
}

// one table prefix per driver, so no driver sees another's rows
const drivers: Driver[] = [
  {
    name: 'bun-sql',
    prefix: 'drv_bun',
    make(schema) {
      const client = new SQL(URL)
      return {
        db: database(bunSql({ client, schema: schema })) as unknown as AnyPgDb,
        close: () => client.close(),
      }
    },
  },
  {
    name: 'node-postgres (Supabase and most hosts)',
    prefix: 'drv_pg',
    make(schema) {
      const pool = new Pool({ connectionString: URL })
      return {
        db: database(nodePg({ client: pool, schema: schema })),
        close: () => pool.end(),
      }
    },
  },
  {
    name: 'postgres.js',
    prefix: 'drv_pjs',
    make(schema) {
      const client = postgres(URL, { max: 5 })
      return {
        db: database(postgresJs({ client, schema: schema })) as unknown as AnyPgDb,
        close: () => client.end(),
      }
    },
  },
  {
    name: 'Neon serverless (WebSocket)',
    prefix: 'drv_neon',
    skip: !wsReachable,
    make(schema) {
      neonConfig.webSocketConstructor = ws
      neonConfig.useSecureWebSocket = false
      neonConfig.pipelineTLS = false
      neonConfig.pipelineConnect = false
      neonConfig.wsProxy = () => WS_PROXY
      const pool = new NeonPool({ connectionString: URL })
      return {
        db: database(neon({ client: pool, schema: schema })) as unknown as AnyPgDb,
        close: () => pool.end(),
      }
    },
  },
]

for (const driver of drivers) {
  describePgChecks({
    label: `@temenosjs/drizzle over ${driver.name}`,
    prefix: driver.prefix,
    skip: !reachable || !!driver.skip,
    make: driver.make,
    exec: (statement) => admin.unsafe(statement),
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
