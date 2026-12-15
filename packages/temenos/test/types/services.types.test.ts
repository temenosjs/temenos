import { expect, it } from 'bun:test'
import { cache, mail, sms, storage } from '../../src/index'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

it('types every call from the contract', () => {
  const usage = async () => {
    const sent = await mail.send({ to: ['a@b.co'], subject: 'Due', html: '<p>x</p>' })
    ok<Eq<typeof sent, { id?: string } | undefined>>()
    await sms.send({ to: '+919876543210', template: 'due', variables: { title: 'Dune' } })
    const stored = await storage.put(new Blob(['x']), { folder: 'covers', private: true })
    ok<Eq<typeof stored, { key: string; size: number; contentType: string }>>()
    const file = await storage.get('k')
    ok<Eq<typeof file, Blob | null>>()
    await cache.set('k', 1, { ttl: 60 })
    // @ts-expect-error subject is required
    await mail.send({ to: 'a@b.co' })
    // @ts-expect-error template is required
    await sms.send({ to: '+91' })
    await cache.set('k', 1, { ttl: '1m' }) // a Duration since 0.3.0
    // @ts-expect-error ttl is seconds or a Duration string such as '1m'
    await cache.set('k', 1, { ttl: 'a minute' })
    // @ts-expect-error unknown method
    await mail.sendBulk([])
  }
  expect(typeof usage).toBe('function')
})
