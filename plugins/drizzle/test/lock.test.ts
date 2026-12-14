import { afterAll, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { createApp, Database, database } from 'temenos'
import { getProvider, registryOf } from '../../../packages/temenos/src/plugins/registry'
import { drizzle } from '../src'

const URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const client = new SQL(URL)
const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
afterAll(async () => {
  await client.close()
})

describe.skipIf(!reachable)('tryLock on Postgres', () => {
  const db = database(drizzleClient({ client }))
  const app = createApp().use(drizzle(db))
  const lock = async () => {
    await app.handle(new Request('http://localhost/none'))
    const provider = getProvider(registryOf(app), Database)
    if (!provider?.tryLock) throw new Error('no tryLock')
    return provider.tryLock
  }

  it('lets one holder run while another asks, and frees the lock afterwards', async () => {
    const tryLock = await lock()
    const log: string[] = []
    const first = tryLock('k1', async () => {
      log.push('first:start')
      await Bun.sleep(150)
      log.push('first:end')
    })
    await Bun.sleep(50)
    const second = await tryLock('k1', async () => void log.push('second'))
    expect(second).toBe(false)
    expect(await first).toBe(true)
    expect(await tryLock('k1', async () => void log.push('third'))).toBe(true)
    expect(log).toEqual(['first:start', 'first:end', 'third'])
  })

  it('different keys do not block each other, and a throwing run frees its lock', async () => {
    const tryLock = await lock()
    const both = await Promise.all([
      tryLock('a', () => Bun.sleep(50)),
      tryLock('b', () => Bun.sleep(50)),
    ])
    expect(both).toEqual([true, true])
    await expect(
      tryLock('c', async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(await tryLock('c', async () => {})).toBe(true)
  })
})
