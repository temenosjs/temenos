import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createPrivateKey, type KeyObject, sign } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, routes, t, verifyWebhook } from '../src'

const WEBHOOK_ID = '1JE4291016473214C'
const CERTS = 'https://api.paypal.com/v1/notifications/certs'
const BODY = '{"event_type":"PAYMENT.CAPTURE.COMPLETED"}'

/** What `https://api.paypal.com` answers. Everything else is refused, so a wrong fetch shows. */
const certificates = new Map<string, string>()
const fetched: string[] = []
const realFetch = globalThis.fetch
let key: KeyObject
let down = false

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paypal-cert-'))
  const [keyFile, certFile] = [join(dir, 'key.pem'), join(dir, 'cert.pem')]
  const made = Bun.spawnSync(
    // biome-ignore format: one command
    ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test', '-keyout', keyFile, '-out', certFile],
  )
  expect(made.exitCode).toBe(0)
  key = createPrivateKey(await readFile(keyFile, 'utf8'))
  certificates.set(`${CERTS}/CERT-360caa42`, await readFile(certFile, 'utf8'))
  certificates.set(`${CERTS}/CERT-later`, await readFile(certFile, 'utf8'))
  await rm(dir, { recursive: true })
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    fetched.push(url)
    if (down) return new Response('busy', { status: 503 })
    const pem = certificates.get(url)
    return pem ? new Response(pem) : new Response('no', { status: 404 })
  }) as typeof fetch
})
afterAll(() => {
  globalThis.fetch = realFetch
})

let counter = 0
function signed(
  change: Record<string, string> = {},
  webhookId = WEBHOOK_ID,
  time = new Date().toISOString(),
) {
  const id = `transmission-${++counter}`
  const text = `${id}|${time}|${webhookId}|${Bun.hash.crc32(BODY)}`
  return {
    'content-type': 'application/json',
    'paypal-transmission-id': id,
    'paypal-transmission-time': time,
    'paypal-transmission-sig': sign('sha256', Buffer.from(text), key).toString('base64'),
    'paypal-cert-url': `${CERTS}/CERT-360caa42`,
    'paypal-auth-algo': 'SHA256withRSA',
    ...change,
  }
}

const build = () =>
  createApp({ logger: { level: 'silent' } }).use(
    routes('/hook').post('/', ({ body }) => ({ got: body.event_type }), {
      webhook: verifyWebhook('paypal', WEBHOOK_ID),
      body: t.Object({ event_type: t.String() }),
    }),
  )
const send = async (
  app: ReturnType<typeof build>,
  headers: Record<string, string>,
  body = BODY,
) => {
  const res = await app.handle(
    new Request('http://localhost/hook/', { method: 'POST', headers, body }),
  )
  return { status: res.status, code: ((await res.json()) as { code?: string }).code }
}

describe('paypal', () => {
  it('lets a signed request through, and downloads the certificate once', async () => {
    const app = build()
    expect((await send(app, signed())).status).toBe(201)
    expect((await send(app, signed())).status).toBe(201)
    expect(fetched).toEqual([`${CERTS}/CERT-360caa42`])
  })

  it('refuses another webhook id, a changed body, a changed time and a missing signature', async () => {
    const app = build()
    const refused = { status: 401, code: 'INVALID_SIGNATURE' }
    expect(await send(app, signed({}, 'another'))).toEqual(refused)
    expect(await send(app, signed(), '{"event_type":"X"}')).toEqual(refused)
    expect(await send(app, signed({ 'paypal-transmission-time': '2020-01-01' }))).toEqual(refused)
    expect(await send(app, signed({ 'paypal-auth-algo': 'none' }))).toEqual(refused)
    expect(await send(app, { 'content-type': 'application/json' })).toEqual(refused)
  })

  it('never follows an address that is not where PayPal keeps its certificates', async () => {
    const app = build()
    fetched.length = 0
    for (const url of [
      'https://evil.example/v1/notifications/certs/CERT-360caa42',
      'https://api.paypal.com.evil.example/v1/notifications/certs/CERT-360caa42',
      'https://api.paypal.com@evil.example/v1/notifications/certs/CERT-360caa42',
      'http://api.paypal.com/v1/notifications/certs/CERT-360caa42',
      'https://api.paypal.com:8443/v1/notifications/certs/CERT-360caa42',
      'https://api.paypal.com/v1/notifications/certs/../../other',
      'not an address',
    ]) {
      expect((await send(app, signed({ 'paypal-cert-url': url }))).code).toBe('INVALID_SIGNATURE')
    }
    expect(fetched).toEqual([])
  })

  it('refuses a certificate PayPal does not have', async () => {
    const res = await send(build(), signed({ 'paypal-cert-url': `${CERTS}/CERT-none` }))
    expect(res).toEqual({ status: 401, code: 'INVALID_SIGNATURE' })
  })

  it('a certificate that cannot be downloaded now is an error, and tried again', async () => {
    const app = build()
    const headers = signed({ 'paypal-cert-url': `${CERTS}/CERT-later` })
    down = true
    expect((await send(app, headers)).status).toBe(500)
    down = false
    expect((await send(app, headers)).status).toBe(201)
  })

  it('takes a retry of the last three days, and refuses a signed delivery older than the window', async () => {
    const app = build()
    const hour = 3_600_000
    const ago = (hours: number) => new Date(Date.now() - hours * hour).toISOString()
    expect((await send(app, signed({}, WEBHOOK_ID, ago(71)))).status).toBe(201)
    expect(await send(app, signed({}, WEBHOOK_ID, ago(24 * 5)))).toEqual({
      status: 401,
      code: 'WEBHOOK_EXPIRED',
    })
  })

  it('refuses the same delivery sent twice', async () => {
    const app = build()
    const headers = signed()
    expect((await send(app, headers)).status).toBe(201)
    expect(await send(app, headers)).toEqual({ status: 401, code: 'WEBHOOK_REPLAYED' })
  })

  // keep these two last: they use up what the app asks PayPal for in a minute
  it('an address PayPal has no certificate at is not asked for again within a minute', async () => {
    const app = build()
    const headers = () => signed({ 'paypal-cert-url': `${CERTS}/CERT-unknown-1` })
    fetched.length = 0
    for (let i = 0; i < 5; i++) {
      expect(await send(app, headers())).toEqual({ status: 401, code: 'INVALID_SIGNATURE' })
    }
    expect(fetched).toEqual([`${CERTS}/CERT-unknown-1`])
  })

  it('many addresses without a certificate stop the downloads for a while, not signed deliveries of a known one', async () => {
    const app = build()
    fetched.length = 0
    const answers: number[] = []
    for (let i = 0; i < 30; i++) {
      answers.push(
        (await send(app, signed({ 'paypal-cert-url': `${CERTS}/CERT-made-up-${i}` }))).status,
      )
    }
    expect(fetched.length).toBeLessThanOrEqual(10)
    expect(answers.slice(-5)).toEqual([500, 500, 500, 500, 500])
    expect((await send(app, signed())).status).toBe(201)
  })
})
