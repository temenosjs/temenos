// ADR-191: slow and repeated queries.
import { afterAll, expect, it } from 'bun:test'
import { Sequelize } from 'sequelize'
import { transaction } from 'temenos'
import { URL } from '../../../packages/temenos/test/helpers/orm-suite'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { sequelize } from '../src'
import { reachable } from './fixtures/library'

const db = new Sequelize(URL, { logging: false })
afterAll(() => db.close())

it.skipIf(!reachable)('counts each query once, in and out of transaction()', async () => {
  const seen = await watchQueries(sequelize(db), async () => {
    await times(6, (id) => db.query('select $1::int as id', { bind: [id] }))
    await db.query("select pg_sleep(0.15), 'ann@example.com'")
    await transaction(() => db.query('select 1 as one'))
  })
  // with BEGIN and COMMIT, and the check at startup, which the first request does here
  expect(seen.count).toBe(11)
  expect(seen.slow).toMatchObject([{ query: 'select pg_sleep(?), ?' }])
  expect(seen.repeated).toMatchObject([{ times: 6, query: 'select ?::int as id' }])
})
