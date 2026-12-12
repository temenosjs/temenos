import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import {
  createApp,
  Database,
  database,
  definePlugin,
  emit,
  event,
  job,
  on,
  routes,
  t,
} from '../src'
import { testApp } from '../src/testing'
import { databaseReachable, TEST_DATABASE_URL } from './db-support'

// A rollback test is "the whole test in one transaction": a job handler or an event listener the test
// runs must see the rows its requests wrote, and must not commit anything of its own.

const reachable = await databaseReachable()
const client = new SQL(TEST_DATABASE_URL, { max: 2 })
type Api = { insert: (name: string) => Promise<unknown>; count: () => Promise<number> }
const api = (sql: SQL): Api => ({
  insert: (name) => sql`insert into rbj_members (name) values (${name})`,
  count: async () => (await sql`select count(*)::int as n from rbj_members`)[0].n as number,
})
const raw = api(client)
const db = database(raw)

const bunSql = definePlugin({
  name: 'bun-sql-jobs',
  provides: Database,
  setup: ({ provide }) =>
    provide(Database, {
      client: raw,
      transaction: async <T>(fn: (tx: unknown) => Promise<T>, outer?: unknown): Promise<T> => {
        const run = (tx: unknown) => fn({ ...api(tx as SQL), sql: tx })
        type Savepointer = { sql: { savepoint: (f: (tx: unknown) => Promise<T>) => Promise<T> } }
        if (outer) return (outer as Savepointer).sql.savepoint(run)
        return (await client.begin((tx) => run(tx))) as T
      },
      ping: async () => void (await client`select 1`),
    }),
})()

const seen: number[] = []
const countMembers = job('count-members', async () => {
  seen.push(await db.count())
})
const MemberAdded = event('member.added', t.Object({ name: t.String() }))
const audit = on(MemberAdded, async function auditMember({ name }) {
  await db.insert(`audit:${name}`)
})

const app = createApp({ logger: { level: 'silent' } })
  .use(bunSql)
  .use(countMembers)
  .use(audit)
  .use(
    routes('/members', { public: true }).post(
      '/',
      async ({ body }) => {
        await db.insert(body.name)
        await emit(MemberAdded, { name: body.name })
        return { ok: true }
      },
      { body: t.Object({ name: t.String() }) },
    ),
  )

describe.skipIf(!reachable)(
  'rollback tests run jobs and listeners inside the test transaction',
  () => {
    beforeAll(async () => {
      await client`drop table if exists rbj_members`
      await client`create table rbj_members (id serial primary key, name text not null)`
    })
    afterAll(async () => {
      if (reachable) await client`drop table if exists rbj_members`
      await client.close()
    })

    it('a job the test runs sees the rows the requests wrote', async () => {
      seen.length = 0
      const t1 = testApp(app, { database: 'rollback' })
      await t1.ready()
      await t1.client.members.post({ name: 'Ann' })
      await t1.events.flush()
      await t1.queue.add('count-members', {})
      await t1.queue.run('count-members')
      expect(seen).toEqual([2]) // the member and the audit row its listener wrote
      await t1.stop()
      expect(await raw.count()).toBe(0)
    })

    it('a listener writes inside the transaction: nothing is left behind', async () => {
      const t1 = testApp(app, { database: 'rollback' })
      await t1.ready()
      await t1.client.members.post({ name: 'Bea' })
      await t1.events.flush()
      expect(await db.count()).toBe(2) // the member and the audit row
      await t1.stop()
      expect(await raw.count()).toBe(0)
    })
  },
)
