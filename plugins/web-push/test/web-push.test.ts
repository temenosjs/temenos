import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto'
import { join } from 'node:path'
import { Push, type PushDevice } from 'temenos'
import { pushContract, startProvider } from 'temenos/testing/contracts'
import { generateVapidKeys, WebPushError, webPush } from '../src'
import { encrypt } from '../src/encrypt'

const keys = generateVapidKeys()
const browser = createECDH('prime256v1')
browser.generateKeys()
const auth = Buffer.from('0123456789abcdef')
const device: PushDevice = {
  id: 'd-1',
  userId: 'ada',
  platform: 'web',
  token: 'https://updates.push.services.mozilla.com/wpush/v2/abc',
  keys: { p256dh: browser.getPublicKey('base64url'), auth: auth.toString('base64url') },
  updatedAt: new Date(),
}

/** What the browser does with a message it receives. */
function decrypt(body: Uint8Array): string {
  const bytes = Buffer.from(body)
  const salt = bytes.subarray(0, 16)
  const server = bytes.subarray(21, 21 + (bytes[20] as number))
  const sealed = bytes.subarray(21 + server.length)
  const derive = (s: Uint8Array, k: Uint8Array, i: Uint8Array, n: number) =>
    Buffer.from(hkdfSync('sha256', k, s, i, n))
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), server])
  const secret = derive(auth, browser.computeSecret(server), info, 32)
  const decipher = createDecipheriv(
    'aes-128-gcm',
    derive(salt, secret, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
    derive(salt, secret, Buffer.from('Content-Encoding: nonce\0'), 12),
  )
  decipher.setAuthTag(sealed.subarray(-16))
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()])
  expect(plain.at(-1)).toBe(2)
  return plain.subarray(0, -1).toString()
}

const calls: { url: string; init: RequestInit; headers: Headers }[] = []
let reply: () => Response = () => new Response(null, { status: 201 })
let spy: ReturnType<typeof spyOn>
const saved = { public: process.env.VAPID_PUBLIC_KEY, private: process.env.VAPID_PRIVATE_KEY }

beforeAll(() => {
  process.env.VAPID_PUBLIC_KEY = keys.publicKey
  process.env.VAPID_PRIVATE_KEY = keys.privateKey
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
    calls.push({ url, init, headers: new Headers(init.headers) })
    return reply()
  }) as never)
})
afterAll(() => {
  spy.mockRestore()
  process.env.VAPID_PUBLIC_KEY = saved.public ?? ''
  process.env.VAPID_PRIVATE_KEY = saved.private ?? ''
})
afterEach(() => {
  calls.length = 0
  reply = () => new Response(null, { status: 201 })
})

const provider = async (options = {}) =>
  (await startProvider(webPush({ subject: 'mailto:help@library.example', ...options }), Push))
    .provider

describe('encryption', () => {
  it('gives the message of RFC 8291, section 5', () => {
    const b64 = (text: string) => Buffer.from(text, 'base64url')
    const body = encrypt(
      new TextEncoder().encode('When I grow up, I want to be a watermelon'),
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      {
        salt: b64('DGv6ra1nlYgDCS1FRnbzlw'),
        privateKey: b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
      },
    )
    expect(Buffer.from(body).toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    )
  })
})

describe('@temenosjs/web-push', () => {
  it('sends JSON only the browser can read, signed for that push service', async () => {
    const push = await provider({ ttl: 60 })
    expect(push.publicKey).toBe(keys.publicKey)
    const message = { title: '“Dune” is due 📚', url: '/loans/1', tag: 'loan:1' }
    expect(await push.send(device, message)).toBeUndefined()

    const call = calls[0]
    expect(call?.url).toBe(device.token)
    expect(call?.init.redirect).toBe('manual')
    expect(call?.headers.get('content-encoding')).toBe('aes128gcm')
    expect(call?.headers.get('ttl')).toBe('60')
    expect(call?.headers.get('topic')).toMatch(/^[\w-]{32}$/)
    expect(JSON.parse(decrypt(call?.init.body as Uint8Array))).toEqual(message)

    const [, token, key] =
      /^vapid t=(.+), k=(.+)$/.exec(call?.headers.get('authorization') ?? '') ?? []
    expect(key).toBe(keys.publicKey)
    const [head, claims, signature] = (token as string).split('.') as [string, string, string]
    const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString())
    expect(read(claims)).toMatchObject({
      aud: 'https://updates.push.services.mozilla.com',
      sub: 'mailto:help@library.example',
    })
    expect(read(claims).exp - Date.now() / 1000).toBeLessThan(24 * 3600)
    const verifier = await crypto.subtle.importKey(
      'raw',
      Buffer.from(keys.publicKey, 'base64url'),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        verifier,
        Buffer.from(signature, 'base64url'),
        Buffer.from(`${head}.${claims}`),
      ),
    ).toBe(true)
  })

  it('accepts only the browsers’ push services', async () => {
    const push = await provider({ services: ['.push.library.example'] })
    const ok = (token: string, more = {}) => push.accepts?.({ ...device, token, ...more })
    for (const good of [
      'https://fcm.googleapis.com/fcm/send/x',
      'https://web.push.apple.com/x',
      'https://wns2-par02p.notify.windows.com/w/?token=x',
      'https://eu.push.library.example/x',
    ]) {
      expect(ok(good)).toBe(true)
    }
    for (const bad of [
      'http://fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://fcm.googleapis.com@evil.example/x',
      'https://evilpush.apple.com.example/',
      'https://169.254.169.254/latest',
      'https://localhost/x',
      'not a url',
    ]) {
      expect(ok(bad)).toBe(false)
    }
    expect(ok(device.token, { keys: null })).toBe(false)
    expect(ok(device.token, { keys: { p256dh: 'x', auth: 'y' } })).toBe(false)
    await expect(
      push.send({ ...device, token: 'https://localhost/' }, { title: 'x' }),
    ).rejects.toBeInstanceOf(WebPushError)
    expect(calls).toHaveLength(0)
  })

  it('reports a subscription that is gone, and throws for anything else', async () => {
    const push = await provider()
    for (const status of [404, 410]) {
      reply = () => new Response(null, { status })
      expect(await push.send(device, { title: 'x' })).toEqual({ gone: true })
    }
    for (const [status, retryable] of [
      [403, false],
      [302, false],
      [429, true],
      [502, true],
    ] as const) {
      reply = () => new Response('no', { status })
      const error = await push.send(device, { title: 'x' }).catch((e: unknown) => e)
      expect(error).toMatchObject({ status, retryable })
    }
    await expect(
      push.send(device, { title: 'x', data: { big: 'x'.repeat(4000) } }),
    ).rejects.toThrow('at most 3993 bytes')
  })

  it('refuses keys that do not belong together', async () => {
    process.env.VAPID_PUBLIC_KEY = generateVapidKeys().publicKey
    try {
      await expect(provider()).rejects.toThrow()
    } finally {
      process.env.VAPID_PUBLIC_KEY = keys.publicKey
    }
  })

  it('prints a pair of keys', async () => {
    const out = await Bun.$`bun ${join(import.meta.dir, '../src/keys.ts')}`.text()
    expect(out).toMatch(/^VAPID_PUBLIC_KEY=[\w-]{87}\nVAPID_PRIVATE_KEY=[\w-]{43}\n$/)
  })
})

pushContract('web-push', async () => ({
  ...(await startProvider(webPush({ subject: 'https://library.example' }), Push)),
  device,
  failNext: () => {
    reply = () => new Response(null, { status: 500 })
  },
}))
