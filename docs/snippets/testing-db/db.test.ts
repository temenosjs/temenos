import { afterAll, beforeAll, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { testApp } from 'temenos/testing'
import { app, client, db, memberFactory, members } from './db'

const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const reachable = await new SQL(url)`select 1`.then(
  () => true,
  () => false,
)

beforeAll(async () => {
  if (!reachable) return
  await client`drop table if exists guide_test_members`
  await client`create table guide_test_members (id serial primary key, email text not null, name text not null)`
})
afterAll(async () => {
  if (reachable) await client`drop table if exists guide_test_members`
  await client.close()
})

// #region test
it.skipIf(!reachable)('a rollback test leaves nothing behind', async () => {
  const t = testApp(app, { database: 'rollback' })
  await t.ready() // so the factory below joins the transaction too

  const member = await memberFactory.create({ name: 'Ann' })
  expect(member.name).toBe('Ann')
  expect(await db.select().from(members)).toHaveLength(1)

  await t.stop() // rolls back
  expect(await db.select().from(members)).toHaveLength(0)
})
// #endregion test
