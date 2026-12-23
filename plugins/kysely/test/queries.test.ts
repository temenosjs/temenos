// ADR-191: slow and repeated queries.
import { afterAll, expect, it } from 'bun:test'
import { Kysely, PostgresDialect, sql } from 'kysely'
import { Pool } from 'pg'
import { database, transaction } from 'temenos'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { kysely } from '../src'
import { URL } from './fixtures/library'

const pool = new Pool({ connectionString: URL, max: 2 })
const reachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
afterAll(() => pool.end())

it.skipIf(!reachable)('counts each query once, with the pool given', async () => {
  const db = database(new Kysely<object>({ dialect: new PostgresDialect({ pool }) }))
  const seen = await watchQueries(kysely(db, { pool }), async () => {
    await times(6, (id) => sql`select ${id}::int as id`.execute(db))
    await sql`select pg_sleep(0.15), 'ann@example.com'`.execute(db)
    await pool.query('select 2') // the callback style inside the pool
  })
  expect(seen.count).toBe(8)
  expect(seen.slow).toMatchObject([{ query: 'select pg_sleep(?), ?' }])
  expect(seen.repeated).toMatchObject([{ times: 6, query: 'select ?::int as id' }])
})

it.skipIf(!reachable)(
  'joins transaction(): the queries inside are seen, BEGIN is not N+1',
  async () => {
    const db = database(new Kysely<object>({ dialect: new PostgresDialect({ pool }) }))
    const seen = await watchQueries(kysely(db, { pool }), () =>
      times(6, (i) => transaction(() => sql.raw(`select ${i} as n${i}`).execute(db))),
    )
    expect(seen.count).toBe(18)
    expect(seen.repeated).toEqual([])
  },
)
