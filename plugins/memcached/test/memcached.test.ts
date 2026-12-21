import { describe, expect, it } from 'bun:test'
import memjs from 'memjs'
import { Cache } from 'temenos'
import { cacheContract, startProvider } from 'temenos/testing/contracts'
import { memcached } from '../src'

const SERVERS = process.env.TEST_MEMCACHED_SERVERS ?? 'localhost:11219'
const probe = memjs.Client.create(SERVERS, { timeout: 0.5, retries: 0 })
const reachable = await probe.get('temenos:probe').then(
  () => true,
  () => false,
)
probe.close()

const prefix = () => `t${Math.random().toString(36).slice(2, 8)}:`

describe.skipIf(!reachable)('@temenosjs/memcached against a real Memcached', () => {
  cacheContract('memcached', () =>
    startProvider(memcached({ servers: SERVERS, prefix: prefix() }), Cache),
  )

  it('keeps keys with spaces and very long keys apart', async () => {
    const { provider, stop } = await startProvider(
      memcached({ servers: SERVERS, prefix: prefix() }),
      Cache,
    )
    const long = `loan ${'x'.repeat(400)}`
    await provider.set('a b', 1)
    await provider.set(long, 2)
    await provider.set(`${long}y`, 3)
    expect(await provider.get('a b')).toBe(1)
    expect(await provider.get(long)).toBe(2)
    expect(await provider.get(`${long}y`)).toBe(3)
    await stop()
  })

  it('shares state between two apps pointing at the same server', async () => {
    const shared = prefix()
    const one = await startProvider(memcached({ servers: SERVERS, prefix: shared }), Cache)
    const two = await startProvider(memcached({ servers: SERVERS, prefix: shared }), Cache)
    await one.provider.set('fine', { member: 7 }, { ttl: 30 })
    expect(await two.provider.get('fine')).toEqual({ member: 7 })
    expect(await one.provider.increment?.('hits', { ttl: 30 })).toBe(1)
    expect(await two.provider.increment?.('hits', { ttl: 30 })).toBe(2)
    // a counter reads back without changing (sliding rate-limit windows)
    expect(await one.provider.count?.('hits')).toBe(2)
    expect(await one.provider.count?.('never')).toBe(0)
    await one.stop()
    await two.stop()
  })

  it('fails (and the cache wrapper tolerates it) when the server is unreachable', async () => {
    const { provider, stop } = await startProvider(
      memcached({ servers: 'localhost:1', timeout: 100 }),
      Cache,
    )
    await expect(provider.get('x')).rejects.toThrow()
    await stop()
  })

  it('refuses to start without servers', async () => {
    const saved = process.env.MEMCACHED_SERVERS
    delete process.env.MEMCACHED_SERVERS
    await expect(startProvider(memcached({}), Cache)).rejects.toThrow()
    if (saved) process.env.MEMCACHED_SERVERS = saved
  })
})
