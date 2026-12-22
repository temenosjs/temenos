import { describe, expect, it } from 'bun:test'
import { AddressNotAllowed, checkUrl, isPublicAddress, resolveTarget } from '../src/address'

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '192.0.0.192',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:8.8.8.8',
    '::127.0.0.1',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'fe80::1%eth0',
    'fec0::1',
    'ff02::1',
    '2002:7f00:1::',
    '2001:0:7f00:1::',
    '2001:db8::1',
    '64:ff9b::7f00:1',
    '64:ff9b::169.254.169.254',
    '64:ff9b:1::1',
    'localhost',
    '',
    '1.2.3',
  ])('refuses %s', (address) => expect(isPublicAddress(address)).toBe(false))

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '172.15.0.1',
    '172.32.0.1',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '2a00:1450:4001:80b::200e',
    '64:ff9b::808:808',
  ])('allows %s', (address) => expect(isPublicAddress(address)).toBe(true))
})

describe('checkUrl', () => {
  it.each([
    'http://example.com/',
    'ftp://example.com/',
    'file:///etc/passwd',
    'not a url',
    'https://user:pass@example.com/',
    // every spelling of a loopback address the URL parser understands
    'https://127.0.0.1/',
    'https://2130706433/',
    'https://0x7f.1/',
    'https://0177.0.0.1/',
    'https://127.1/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://169.254.169.254/latest/meta-data',
  ])('refuses %s', (url) => expect(() => checkUrl(url, false)).toThrow(AddressNotAllowed))

  it('allows a public https address, with any port', () => {
    expect(checkUrl('https://example.com:8443/hooks?x=1', false).host).toBe('example.com:8443')
  })

  it('allows http and internal addresses only when told to', () => {
    expect(checkUrl('http://localhost:4000/', true).port).toBe('4000')
    expect(() => checkUrl('ftp://localhost/', true)).toThrow(AddressNotAllowed)
  })
})

describe('resolveTarget', () => {
  const answers = (...addresses: string[]) => {
    return async () => addresses.map((a) => ({ address: a, family: a.includes(':') ? 6 : 4 }))
  }
  const url = new URL('https://hooks.example.com/')

  it('refuses a name that points inside the network, without saying where', async () => {
    const error = await resolveTarget(url, false, answers('10.0.0.5')).catch((e) => e)
    expect(error).toBeInstanceOf(AddressNotAllowed)
    expect(error.message).not.toContain('10.0.0.5')
  })

  it('refuses a name when any of its addresses is internal', async () => {
    await expect(
      resolveTarget(url, false, answers('93.184.216.34', '127.0.0.1')),
    ).rejects.toBeInstanceOf(AddressNotAllowed)
  })

  it('answers the address to connect to, IPv4 first', async () => {
    expect(await resolveTarget(url, false, answers('2606:4700::1', '93.184.216.34'))).toBe(
      '93.184.216.34',
    )
  })

  it('refuses localhost with a trailing dot', async () => {
    await expect(resolveTarget(new URL('https://localhost./'), false)).rejects.toBeInstanceOf(
      AddressNotAllowed,
    )
  })
})
