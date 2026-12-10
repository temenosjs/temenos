import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { pgTable, serial } from 'drizzle-orm/pg-core'
import { createApp, database, routes } from 'temenos'
import { checkHealth, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { drizzle } from '../src'
import { TEST_DATABASE_URL } from './fixtures/library'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('health tests skipped: run `docker compose up -d postgres`')

const things = pgTable('hc_things', { id: serial('id').primaryKey() })
const client = new SQL(TEST_DATABASE_URL, { max: 2 })
const db = database(drizzleClient({ client, schema: { things } }))

afterAll(async () => {
  await client.close()
})

const appWith = (plugin: ReturnType<typeof drizzle>) =>
  createApp({ logger: { level: 'silent' } })
    .use(plugin)
    .use(routes('/x', { public: true }).get('/', () => 'x'))

/** Plugins start on the first request, and only started plugins are checked. */
const started = async (app: ReturnType<typeof appWith>) => {
  await app.handle(new Request('http://localhost/x/'))
  return checkHealth(registryOf(app) as never)
}

describe.skipIf(!reachable)('the drizzle plugin reports database health', () => {
  it('is ok when the database answers', async () => {
    expect(await started(appWith(drizzle(db)))).toEqual([{ plugin: 'drizzle', ok: true }])
  })

  it('is not ok, with the reason, when the database does not', async () => {
    const dead = new SQL('postgres://temenos:temenos@localhost:1/nowhere', { max: 1 })
    const deadDb = database(drizzleClient({ client: dead, schema: { things } }))
    const results = await started(appWith(drizzle(deadDb)))
    expect(results).toHaveLength(1)
    expect(results[0]?.plugin).toBe('drizzle')
    expect(results[0]?.ok).toBe(false)
    expect(results[0]?.error).toBeTruthy()
    await dead.close().catch(() => undefined)
  })
})
