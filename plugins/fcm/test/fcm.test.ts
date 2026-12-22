import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { Push, type PushDevice } from 'temenos'
import { pushContract, startProvider } from 'temenos/testing/contracts'
import { fcm } from '../src'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const CREDENTIALS = JSON.stringify({
  project_id: 'library-app',
  client_email: 'push@library-app.iam.gserviceaccount.com',
  private_key: privateKey,
})
const device: PushDevice = {
  id: 'd-1',
  userId: 'ada',
  platform: 'ios',
  token: 'phone-token',
  keys: null,
  updatedAt: new Date(),
}
const sentOk = () => Response.json({ name: 'projects/library-app/messages/1' })
const failure = (status: number, code: string, details: object[] = [{ errorCode: code }]) =>
  Response.json({ error: { message: 'no', status: code, details } }, { status })

const calls: { url: string; init: RequestInit }[] = []
let tokensAsked = 0
let reply: () => Response = sentOk
let spy: ReturnType<typeof spyOn>
const saved = process.env.FCM_CREDENTIALS

beforeAll(() => {
  process.env.FCM_CREDENTIALS = CREDENTIALS
  spy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      tokensAsked++
      return Response.json({ access_token: 'ya29.token', expires_in: 3600 })
    }
    calls.push({ url, init })
    return reply()
  }) as never)
})
afterAll(() => {
  spy.mockRestore()
  if (saved === undefined) delete process.env.FCM_CREDENTIALS
  else process.env.FCM_CREDENTIALS = saved
})
afterEach(() => {
  calls.length = 0
  reply = sentOk
})

describe('@temenosjs/fcm', () => {
  it('sends to the project of the key, for every platform, with one access token', async () => {
    const { provider } = await startProvider(fcm({ ttl: 60 }), Push)
    const before = tokensAsked
    const result = await provider.send(device, {
      title: '"Dune" is due',
      body: 'Return it by 5 Jan.',
      url: '/loans/1',
      tag: 'loan:1',
      data: { type: 'loan-due' },
    })
    expect(result).toEqual({ id: 'projects/library-app/messages/1' })
    await provider.send(device, { title: 'x', url: 'https://library.example/loans/1' })
    expect(tokensAsked - before).toBe(1)

    expect(calls[0]?.url).toBe('https://fcm.googleapis.com/v1/projects/library-app/messages:send')
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer ya29.token')
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      message: {
        token: 'phone-token',
        notification: { title: '"Dune" is due', body: 'Return it by 5 Jan.' },
        data: { type: 'loan-due', url: '/loans/1' },
        android: { priority: 'HIGH', ttl: '60s', notification: { tag: 'loan:1' } },
        apns: {
          headers: {
            'apns-expiration': expect.stringMatching(/^\d{10}$/),
            'apns-collapse-id': expect.stringMatching(/^[0-9a-f]{64}$/),
          },
          payload: { aps: { sound: 'default' } },
        },
        webpush: { headers: { TTL: '60' }, notification: { tag: 'loan:1' } },
      },
    })
    expect(JSON.parse(calls[1]?.init.body as string).message.webpush.fcm_options).toEqual({
      link: 'https://library.example/loans/1',
    })
  })

  it('reports a token that is gone, and throws for anything else', async () => {
    const { provider } = await startProvider(fcm(), Push)
    reply = () => failure(404, 'UNREGISTERED')
    expect(await provider.send(device, { title: 'x' })).toEqual({ gone: true })
    reply = () =>
      failure(400, 'INVALID_ARGUMENT', [
        { errorCode: 'INVALID_ARGUMENT' },
        { fieldViolations: [{ field: 'message.token' }] },
      ])
    expect(await provider.send(device, { title: 'x' })).toEqual({ gone: true })
    for (const [status, code, retryable] of [
      [400, 'INVALID_ARGUMENT', false],
      [403, 'SENDER_ID_MISMATCH', false],
      [429, 'QUOTA_EXCEEDED', true],
      [503, 'UNAVAILABLE', true],
    ] as const) {
      reply = () => failure(status, code)
      const error = await provider.send(device, { title: 'x' }).catch((e: unknown) => e)
      expect(error).toMatchObject({ status, code, retryable })
    }
  })

  it('does not take a browser subscription', async () => {
    const { provider } = await startProvider(fcm(), Push)
    const web = { platform: 'web' as const, keys: { p256dh: 'p', auth: 'a' } }
    expect(provider.accepts?.({ ...web, token: 'https://fcm.googleapis.com/x' })).toBe(false)
    expect(provider.accepts?.({ ...web, token: 'a-firebase-web-token', keys: null })).toBe(true)
  })
})

pushContract('fcm', async () => ({
  ...(await startProvider(fcm(), Push)),
  device,
  failNext: () => {
    reply = () => failure(500, 'INTERNAL')
  },
}))
