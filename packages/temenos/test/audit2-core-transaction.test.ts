// A request that nobody waits for any more (answered 408, or its client hung up) does not start a
// transaction when its turn for a connection comes: the pool serves the requests still wanted.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { connect } from 'node:net'
import { SQL } from 'bun'
import { createApp, Database, definePlugin, routes, transaction } from '../src'

setDefaultTimeout(60_000)

const url =
  process.env.DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  'postgres://temenos:temenos@localhost:15429/temenos_test'

async function reachable(): Promise<boolean> {
  const sql = new SQL(url)
  try {
    await sql`select 1`
    return true
  } catch {
    return false
  } finally {
    await sql.close()
  }
}

const quiet = { logger: { level: 'silent' as const }, security: { rateLimit: false as const } }
const up = await reachable()
const pools: SQL[] = []

/** An app on Postgres with a small pool; `/loans/slow` holds a connection for `ms`. */
function library(max: number, ms: number) {
  const sql = new SQL({ url, max })
  pools.push(sql)
  const open = new AsyncLocalStorage<SQL>()
  const ran = { count: 0 }
  const postgres = definePlugin({
    name: 'small-pool',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: sql,
        transaction: (fn) => sql.begin((tx) => open.run(tx, () => fn(tx))) as never,
        ping: async () => {
          await sql`select 1`
        },
      }),
  })()
  const slow = () =>
    transaction(async () => {
      ran.count += 1
      const tx = open.getStore() as SQL
      await tx`select pg_sleep(${ms / 1000})`
      return { ok: true }
    })
  const app = createApp(quiet)
    .use(postgres)
    .use(
      routes('/loans', { public: true })
        .get('/slow', slow)
        .get('/short', slow, { timeout: '100ms' })
        .get('/quick', () =>
          transaction(async () => {
            const tx = open.getStore() as SQL
            await tx`select 1`
            return { ok: true }
          }),
        ),
    )
  return { app, ran }
}

afterAll(async () => {
  for (const pool of pools) await pool.close()
})

describe.skipIf(!up)('transaction() and a request nobody waits for', () => {
  it('a request answered 408 while it waited for a connection does not run its transaction', async () => {
    const { app, ran } = library(1, 300)
    app.listen({ port: 0, hostname: '127.0.0.1' })
    try {
      const base = `http://127.0.0.1:${app.server?.port}`
      const answers = await Promise.all([1, 2, 3].map(() => fetch(`${base}/loans/short`)))
      expect(answers.map((r) => r.status)).toEqual([408, 408, 408])
      // the one that had the connection runs to its end (and rolls back); the two behind it do not start
      expect((await fetch(`${base}/loans/quick`)).status).toBe(200)
      // counted, not timed: a busy machine is slow, but it never starts work it should not
      await Bun.sleep(700)
      expect(ran.count).toBe(1)
    } finally {
      await app.stop(true)
    }
  })

  it('requests whose clients hung up do not hold the pool for the requests after them', async () => {
    const { app, ran } = library(2, 400)
    app.listen({ port: 0, hostname: '127.0.0.1' })
    try {
      const port = app.server?.port as number
      const sockets = Array.from({ length: 14 }, () => {
        const socket = connect(port, '127.0.0.1', () => {
          socket.write('GET /loans/slow HTTP/1.1\r\nHost: library.example\r\n\r\n')
        })
        socket.on('error', () => {})
        return socket
      })
      // the pool is full: two transactions run, twelve requests wait
      for (let i = 0; i < 400 && ran.count < 2; i++) await Bun.sleep(25)
      await Bun.sleep(100)
      for (const socket of sockets) socket.destroy()
      await Bun.sleep(50)
      const started = Date.now()
      const answer = await fetch(`http://127.0.0.1:${port}/loans/quick`)
      const waited = Date.now() - started
      expect(answer.status).toBe(200)
      // no longer than the two transactions that were running when the clients left; all fourteen
      // one after another would be 2.8 s
      expect(waited).toBeLessThan(2000)
      // and none of the twelve starts afterwards
      await Bun.sleep(900)
      expect(ran.count).toBe(2)
    } finally {
      await app.stop(true)
    }
  })

  it('a client that stays gets its transaction, also after a wait', async () => {
    const { app, ran } = library(1, 100)
    app.listen({ port: 0, hostname: '127.0.0.1' })
    try {
      const base = `http://127.0.0.1:${app.server?.port}`
      const answers = await Promise.all([1, 2, 3].map(() => fetch(`${base}/loans/slow`)))
      expect(answers.map((r) => r.status)).toEqual([200, 200, 200])
      expect(ran.count).toBe(3)
    } finally {
      await app.stop(true)
    }
  })
})
