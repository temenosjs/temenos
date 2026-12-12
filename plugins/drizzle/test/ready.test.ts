import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { pgTable, serial } from 'drizzle-orm/pg-core'
import { createApp, database, routes } from 'temenos'
import { drizzle } from '../src'
import { TEST_DATABASE_URL } from './fixtures/library'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('ready tests skipped: run `docker compose up -d postgres`')

const things = pgTable('rd_things', { id: serial('id').primaryKey() })
const live = new SQL(TEST_DATABASE_URL, { max: 2 })
const dead = new SQL('postgres://temenos:temenos@localhost:1/nowhere', { max: 1 })
afterAll(async () => {
  await live.close()
  await dead.close().catch(() => undefined)
})

const appFor = (client: SQL) =>
  createApp({ logger: { level: 'silent' } })
    .use(drizzle(database(drizzleClient({ client, schema: { things } }))))
    .use(routes('/x', { public: true }).get('/', () => 'x'))

const ready = async (app: ReturnType<typeof appFor>) => {
  // plugins start on the first request; only started plugins are checked
  await app.handle(new Request('http://localhost/x/'))
  return app.handle(new Request('http://localhost/ready'))
}

describe.skipIf(!reachable)('/ready with Postgres', () => {
  it('answers 200 while the database answers', async () => {
    expect((await ready(appFor(live))).status).toBe(200)
  })

  it('answers 503 naming the drizzle plugin when Postgres is down', async () => {
    const res = await ready(appFor(dead))
    expect(res.status).toBe(503)
    const body = (await res.json()) as { status: string; checks: { plugin: string; ok: boolean }[] }
    expect(body.status).not.toBe('ok')
    expect(body.checks).toContainEqual(expect.objectContaining({ plugin: 'drizzle', ok: false }))
  })
})
