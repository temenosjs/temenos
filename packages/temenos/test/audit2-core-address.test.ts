// With `trustProxy`, the address a proxy wrote counts as one client however the proxy writes it:
// bare, with a port, in brackets, or both.
import { describe, expect, it } from 'bun:test'
import { createApp, currentRequest, routes } from '../src'
import { clientAddress, forwardedAddress } from '../src/elysia/rate-limit'

const server = { requestIP: () => ({ address: '10.0.0.9' }) }
const from = (forwarded: string, proxies = 1) =>
  clientAddress(
    new Request('http://localhost/', { headers: { 'x-forwarded-for': forwarded } }),
    server,
    proxies,
  )

describe('a forwarded address', () => {
  it('is the same with and without a port or brackets', () => {
    expect(forwardedAddress('203.0.113.7')).toBe('203.0.113.7')
    expect(forwardedAddress('203.0.113.7:51234')).toBe('203.0.113.7')
    expect(forwardedAddress('2001:db8:1:2::1')).toBe('2001:db8:1:2::1')
    expect(forwardedAddress('[2001:db8:1:2::1]')).toBe('2001:db8:1:2::1')
    expect(forwardedAddress('[2001:db8:1:2::1]:443')).toBe('2001:db8:1:2::1')
    expect(forwardedAddress('[::ffff:198.51.100.1]')).toBe('::ffff:198.51.100.1')
    expect(forwardedAddress('::ffff:198.51.100.1')).toBe('::ffff:198.51.100.1')
    expect(forwardedAddress('fe80::1%eth0')).toBe('fe80::1%eth0')
  })

  it('that is not an address is not used: the connection is', () => {
    for (const entry of [
      '',
      'unknown',
      '_hidden',
      'library.example',
      '203.0.113.7:',
      '[::1',
      '[::1]x',
      '1.2.3.4:5:6',
      '999.1.1.1',
    ])
      expect(forwardedAddress(entry)).toBeUndefined()
    expect(from('unknown')).toBe('10.0.0.9')
    expect(from('203.0.113.7:1000')).toBe('203.0.113.7')
    expect(from('198.51.100.1, [2001:db8::5]:8443')).toBe('2001:db8::5')
    expect(from('198.51.100.1:99, 203.0.113.7', 2)).toBe('198.51.100.1')
  })

  it('counts one client as one, whatever port each of its connections has', async () => {
    const app = createApp({
      logger: { level: 'silent' },
      security: { trustProxy: 1, rateLimit: false },
    }).use(
      routes('/loans', { public: true })
        .post('/', () => 'LOAN', { rateLimit: { max: 3, per: '1m' } })
        .get('/who', () => ({ ip: currentRequest()?.ip })),
    )
    const post = (forwarded: string) =>
      Promise.resolve(
        app.handle(
          new Request('http://localhost/loans/', {
            method: 'POST',
            headers: { 'x-forwarded-for': forwarded },
          }),
        ),
      ).then((answer) => answer.status)
    const v4 = []
    for (const port of [1000, 1001, 1002, 1003, 1004]) v4.push(await post(`192.0.2.5:${port}`))
    expect(v4).toEqual([201, 201, 201, 429, 429])
    const v6 = []
    for (const entry of [
      '2001:db8:1:2::1',
      '[2001:db8:1:2::1]',
      '[2001:db8:1:2::9]:443',
      '[2001:db8:1:2::1]:444',
    ])
      v6.push(await post(entry))
    expect(v6).toEqual([201, 201, 201, 429])
    const mapped = []
    for (const entry of [
      '198.51.100.1',
      '::ffff:198.51.100.1',
      '[::ffff:198.51.100.1]',
      '198.51.100.1:80',
    ])
      mapped.push(await post(entry))
    expect(mapped).toEqual([201, 201, 201, 429])
    const who = await app.handle(
      new Request('http://localhost/loans/who', {
        headers: { 'x-forwarded-for': '192.0.2.5:1000' },
      }),
    )
    expect(await who.json()).toEqual({ ip: '192.0.2.5' })
  })
})
