// ADR-191: slow and repeated queries.
import { afterAll, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { transaction } from 'temenos'
import { DataSource } from 'typeorm'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { typeorm } from '../src'
import { reachable } from './fixtures/library'

const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const db = new DataSource({ type: 'postgres', url })
afterAll(async () => {
  if (db.isInitialized) await db.destroy()
})

it.skipIf(!reachable)('counts each query once, in and out of transaction()', async () => {
  const seen = await watchQueries(typeorm(db), async () => {
    await times(6, (id) => db.query('select $1::int as id', [id]))
    await db.query("select pg_sleep(0.15), 'ann@example.com'")
    await transaction(() => db.query('select 1 as one'))
  })
  // BEGIN and COMMIT are queries of the transaction
  expect(seen.count).toBe(10)
  expect(seen.slow).toMatchObject([{ query: 'select pg_sleep(?), ?' }])
  expect(seen.repeated).toMatchObject([{ times: 6, query: 'select ?::int as id' }])
})

it.each(['kysely', 'mikro-orm', 'prisma', 'sequelize'])(
  '@temenosjs/%s has the same watch-pg.ts',
  (other) => {
    const read = (plugin: string) =>
      readFileSync(join(import.meta.dir, '../../..', plugin, 'src/watch-pg.ts'), 'utf8')
    expect(read('plugins/typeorm')).toBe(read(`plugins/${other}`))
  },
)
