import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'
import { createApp, database } from 'temenos'
import { testApp } from 'temenos/testing'
import { drizzle } from '../src'
import { defineFactory } from '../src/factory'
import { defineSeed } from '../src/seed'
import { TEST_DATABASE_URL } from './fixtures/library'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('factory tests skipped: run `docker compose up -d postgres`')

const members = pgTable('fac_members', {
  id: serial('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name').notNull(),
})
// a small pool: the whole suite shares one Postgres, and a rollback test holds a connection
const client = new SQL(TEST_DATABASE_URL, { max: 2 })
const db = database(drizzleClient({ client, schema: { members } }))
const app = createApp({ logger: { level: 'silent' } }).use(drizzle(db))

const memberFactory = defineFactory(db, members, ({ seq, fake }) => ({
  email: fake.email(),
  name: fake.name(),
  ...(seq > 100 ? {} : {}),
}))

afterAll(async () => {
  if (reachable) await client`drop table if exists fac_members`
  await client.close()
})

describe.skipIf(!reachable)('defineFactory()', () => {
  beforeEach(async () => {
    await client`drop table if exists fac_members`
    await client`create table fac_members (id serial primary key, email text not null, name text not null)`
  })

  it('creates a row from the builder', async () => {
    const member = await memberFactory.create()
    expect(member.name).toMatch(/^Member \d+$/)
    expect(member.email).toMatch(/@example\.test$/)
    expect(member.id).toBeGreaterThan(0)
  })

  it('overrides win over the builder', async () => {
    const member = await memberFactory.create({ name: 'Ann' })
    expect(member.name).toBe('Ann')
    expect(member.email).toMatch(/@example\.test$/)
  })

  it('createMany gives each row its own values', async () => {
    const three = await memberFactory.createMany(3)
    expect(three).toHaveLength(3)
    expect(new Set(three.map((m) => m.email)).size).toBe(3)
    expect(await memberFactory.createMany(0)).toEqual([])
  })

  it('build() makes values without touching the database', async () => {
    const values = memberFactory.build({ name: 'Draft' })
    expect(values.name).toBe('Draft')
    expect(await db.select().from(members)).toHaveLength(0)
  })

  it('reload() reads the row again', async () => {
    const member = await memberFactory.create()
    await db.update(members).set({ name: 'Renamed' }).where(eq(members.id, member.id))
    expect(member.name).not.toBe('Renamed')
    expect((await memberFactory.reload(member)).name).toBe('Renamed')
  })

  it('rows made in a rollback test app are undone, requests and factories alike', async () => {
    const t = testApp(app, { database: 'rollback' })
    await t.ready()
    await memberFactory.createMany(2)
    expect(await db.select().from(members)).toHaveLength(2)
    await t.stop()
    expect(await db.select().from(members)).toHaveLength(0)
  })
})

describe('defineSeed()', () => {
  it('names the seed and runs it once', async () => {
    let ran = 0
    const seed = defineSeed('genres', () => {
      ran += 1
    })
    expect(seed.name).toBe('genres')
    await seed.run()
    expect(ran).toBe(1)
  })

  it('needs a name', () => {
    expect(() => defineSeed('  ', async () => {})).toThrow(/needs a name/)
  })
})
