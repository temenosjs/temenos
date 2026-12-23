// ADR-191: slow and repeated queries.
import { afterAll, expect, it } from 'bun:test'
import { MikroORM } from '@mikro-orm/postgresql'
import { transaction } from 'temenos'
import { URL } from '../../../packages/temenos/test/helpers/orm-suite'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { mikroOrm } from '../src'
import { Loan, Member, reachable } from './fixtures/library'

const orm = new MikroORM({ clientUrl: URL, entities: [Member, Loan] })
afterAll(() => orm.close())

it.skipIf(!reachable)('counts each query once, in and out of transaction()', async () => {
  const seen = await watchQueries(mikroOrm(orm), async () => {
    await times(6, (id) => orm.em.execute('select ?::int as id', [id]))
    await orm.em.execute("select pg_sleep(0.15), 'ann@example.com'")
    await transaction(() => orm.em.execute('select 1 as one'))
  })
  // BEGIN and COMMIT are queries of the transaction
  expect(seen.count).toBe(10)
  expect(seen.slow).toMatchObject([{ query: 'select pg_sleep(?), ?' }])
  expect(seen.repeated).toMatchObject([{ times: 6, query: 'select ?::int as id' }])
})
