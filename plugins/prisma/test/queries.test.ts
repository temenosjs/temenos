// ADR-191: slow and repeated queries.
import { expect, it } from 'bun:test'
import { join } from 'node:path'
import { PrismaPg } from '@prisma/adapter-pg'
import { database, transaction } from 'temenos'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { prisma } from '../src'
import { reachable, type TestClient, URL } from './fixtures/library'
import { connect } from './fixtures/library8'

it.skipIf(!reachable)('reports what Prisma sends, in and out of transaction()', async () => {
  // a client of its own: connections opened before the plugin was made are not watched
  const { PrismaClient } = (await import(
    join(import.meta.dir, 'fixtures/generated/client.ts')
  )) as {
    PrismaClient: new (options: { adapter: unknown }) => TestClient
  }
  const db = database(new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) }))
  const raw = db as unknown as {
    $queryRawUnsafe(text: string): Promise<unknown>
    $disconnect(): Promise<void>
  }
  const seen = await watchQueries(prisma(db as never), async () => {
    await times(6, (i) =>
      db.member.updateMany({ where: { id: i }, data: { name: 'ann@example.com' } }),
    )
    await transaction(() => times(5, () => db.member.count()))
    await raw.$queryRawUnsafe("select pg_sleep(0.15)::text, 'ann@example.com'")
  })
  await raw.$disconnect()
  expect(seen.count).toBeGreaterThanOrEqual(12)
  expect(seen.slow).toMatchObject([{ query: 'select pg_sleep(?)::text, ?' }])
  expect(seen.repeated).toHaveLength(1)
  expect(seen.repeated[0]).toMatchObject({ times: 6, query: expect.stringContaining('UPDATE') })
  expect(JSON.stringify([seen.slow, seen.repeated])).not.toContain('ann@')
})

it.skipIf(!reachable)('reports what Prisma 8 sends through the pool', async () => {
  const { pool, client, db } = connect(URL)
  const books = () => db.orm.public.Book
  const seen = await watchQueries(prisma(db, { pool }), async () => {
    await times(6, (id) => books().where({ id }).all())
    await transaction(() => times(5, () => books().all()))
    await pool.query("select pg_sleep(0.15), 'ann@example.com'")
  })
  await client.close()
  await pool.end().catch(() => {})
  expect(seen.count).toBeGreaterThanOrEqual(12)
  expect(seen.slow).toMatchObject([{ query: 'select pg_sleep(?), ?' }])
  expect(seen.repeated).toHaveLength(1)
  expect(seen.repeated[0]).toMatchObject({ times: 6 })
  expect(JSON.stringify([seen.slow, seen.repeated])).not.toContain('ann@')
})
