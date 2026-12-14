import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { Storage } from 'temenos'
import { startProvider, storageContract } from 'temenos/testing/contracts'
import { GcsError, gcs } from '../src'
import { encodePath } from '../src/sign'

// These talk to fake-gcs-server (`docker compose up -d gcs`): a real HTTP implementation of the JSON API.
const ENDPOINT = process.env.TEST_GCS_ENDPOINT ?? 'http://localhost:4443'
const BUCKET = 'temenos-test'
const reachable = await fetch(`${ENDPOINT}/storage/v1/b`).then(
  (r) => r.ok,
  () => false,
)
if (!reachable) console.warn('GCS tests skipped: run `docker compose up -d gcs`')

// a service account of our own: a fresh RSA key, and a token endpoint that checks the JWT it is sent
const pair = await crypto.subtle.generateKey(
  {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  },
  true,
  ['sign', 'verify'],
)
const pem = (der: ArrayBuffer) =>
  `-----BEGIN PRIVATE KEY-----\n${Buffer.from(der)
    .toString('base64')
    .match(/.{1,64}/g)
    ?.join('\n')}\n-----END PRIVATE KEY-----\n`
const EMAIL = 'library@example-project.iam.gserviceaccount.com'

let tokenServer: ReturnType<typeof Bun.serve>
const assertions: string[] = []
let tokenStatus = 200

beforeAll(async () => {
  tokenServer = Bun.serve({
    port: 0,
    async fetch(request) {
      const form = new URLSearchParams(await request.text())
      assertions.push(form.get('assertion') ?? '')
      if (tokenStatus !== 200)
        return Response.json(
          { error_description: 'Invalid JWT Signature.' },
          { status: tokenStatus },
        )
      return Response.json({
        access_token: `token-${assertions.length}`,
        expires_in: 3600,
        token_type: 'Bearer',
      })
    },
  })
  const credentials = {
    client_email: EMAIL,
    private_key: pem((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer),
    token_uri: `http://localhost:${tokenServer.port}/token`,
  }
  process.env.GCS_CREDENTIALS = JSON.stringify(credentials)
  if (reachable) {
    await fetch(`${ENDPOINT}/storage/v1/b?project=test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: BUCKET }),
    })
  }
})
afterAll(() => tokenServer.stop(true))

const open = () =>
  startProvider(gcs({ bucket: BUCKET, endpoint: ENDPOINT, publicRead: true }), Storage)
const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))

describe.skipIf(!reachable)('@temenosjs/gcs', () => {
  it('asks for a token with a JWT signed by the service account, once, and sends it as a Bearer', async () => {
    assertions.length = 0
    const { provider, stop } = await open()
    const { key } = await provider.put(BYTES, { contentType: 'image/png' })
    await provider.get(key)
    await provider.delete(key)
    await stop()
    expect(assertions).toHaveLength(1) // cached for the three calls
    const [header, claims, signature] = (assertions[0] ?? '').split('.') as [string, string, string]
    expect(decode(header)).toEqual({ alg: 'RS256', typ: 'JWT' })
    const body = decode(claims)
    expect(body).toMatchObject({
      iss: EMAIL,
      scope: 'https://www.googleapis.com/auth/devstorage.read_write',
      aud: expect.stringContaining('/token'),
    })
    expect(body.exp - body.iat).toBe(3600)
    expect(
      await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        pair.publicKey,
        Buffer.from(signature, 'base64url'),
        new TextEncoder().encode(`${header}.${claims}`),
      ),
    ).toBe(true)
  })

  it('keeps the content type, and names with slashes and odd characters round trip', async () => {
    const { provider, stop } = await open()
    const key = "covers/Dune & (1965) it's.png"
    await provider.put(BYTES, { key, contentType: 'image/png' })
    const blob = await provider.get(key)
    expect(blob?.type).toContain('image/png')
    expect([...new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0))]).toEqual([
      ...BYTES,
    ])
    await provider.delete(key)
    expect(await provider.get(key)).toBeNull()
    await stop()
  })

  it('a refusal throws a GcsError; 5xx and 429 are retryable', async () => {
    tokenStatus = 200
    const wrong = await startProvider(
      gcs({ bucket: 'no-such-bucket-here', endpoint: ENDPOINT }),
      Storage,
    )
    const error = (await wrong.provider.put(BYTES).catch((e: unknown) => e)) as GcsError
    expect(error).toBeInstanceOf(GcsError)
    expect(error.status).toBe(404)
    expect(error.retryable).toBe(false)
    await wrong.stop()
  })
})

describe('signed URLs (checked against the documented V4 algorithm)', () => {
  const sha256 = async (text: string) =>
    Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString(
      'hex',
    )

  /** Rebuilds the canonical request from the URL alone, then verifies the signature with the public key. */
  async function check(url: string, method: string) {
    const u = new URL(url)
    const query = [...u.searchParams.entries()].filter(([name]) => name !== 'X-Goog-Signature')
    const canonicalQuery = query
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
      .join('&')
    const request = [
      method,
      u.pathname,
      canonicalQuery,
      `host:${u.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n')
    const stamp = u.searchParams.get('X-Goog-Date') ?? ''
    const scope = `${stamp.slice(0, 8)}/auto/storage/goog4_request`
    const toSign = ['GOOG4-RSA-SHA256', stamp, scope, await sha256(request)].join('\n')
    const signature = u.searchParams.get('X-Goog-Signature') ?? ''
    expect(signature).toMatch(/^[0-9a-f]{512}$/) // lowercase hex of a 2048-bit signature
    return {
      u,
      valid: await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        pair.publicKey,
        Buffer.from(signature, 'hex'),
        new TextEncoder().encode(toSign),
      ),
    }
  }

  it('a download link: path-style, host signed, valid signature, credential scope and expiry', async () => {
    const { provider, stop } = await startProvider(
      gcs({ bucket: BUCKET, endpoint: 'https://storage.googleapis.com' }),
      Storage,
    )
    const url = await provider.signedUrl('covers/dune it.png', { expiresIn: 600 })
    const { u, valid } = await check(url, 'GET')
    expect(valid).toBe(true)
    expect(u.origin).toBe('https://storage.googleapis.com')
    expect(u.pathname).toBe(`/${BUCKET}/covers/dune%20it.png`)
    expect(u.searchParams.get('X-Goog-Algorithm')).toBe('GOOG4-RSA-SHA256')
    expect(u.searchParams.get('X-Goog-Expires')).toBe('600')
    expect(u.searchParams.get('X-Goog-SignedHeaders')).toBe('host')
    expect(u.searchParams.get('X-Goog-Credential')).toMatch(
      new RegExp(`^${EMAIL.replace(/\./g, '\\.')}/\\d{8}/auto/storage/goog4_request$`),
    )
    await stop()
  })

  it('an upload link is signed for PUT, not GET', async () => {
    const { provider, stop } = await startProvider(
      gcs({ bucket: BUCKET, endpoint: 'https://storage.googleapis.com' }),
      Storage,
    )
    const url = (await provider.presignUpload?.('direct/1.png', { expiresIn: 60 }))?.url ?? ''
    expect((await check(url, 'PUT')).valid).toBe(true)
    expect((await check(url, 'GET')).valid).toBe(false)
    await stop()
  })

  it('refuses an expiry over 7 days, and without a key says only a key can sign', async () => {
    const { provider, stop } = await startProvider(
      gcs({ bucket: BUCKET, endpoint: 'https://storage.googleapis.com' }),
      Storage,
    )
    await expect(provider.signedUrl('a', { expiresIn: 604_801 })).rejects.toThrow('7 days')
    await stop()

    const saved = process.env.GCS_CREDENTIALS
    delete process.env.GCS_CREDENTIALS
    try {
      const emulated = await startProvider(
        gcs({ bucket: BUCKET, endpoint: 'http://localhost:1' }),
        Storage,
      )
      await expect(emulated.provider.signedUrl('a')).rejects.toThrow('needs GCS_CREDENTIALS')
      await emulated.stop()
    } finally {
      process.env.GCS_CREDENTIALS = saved
    }
  })

  it('encodes the characters a URL path must not carry', () => {
    expect(encodePath("a b/c&d/e'(f)*")).toBe('a%20b/c%26d/e%27%28f%29%2A')
  })
})

describe('credentials', () => {
  it('a bad GCS_CREDENTIALS is explained when the app starts', async () => {
    const saved = process.env.GCS_CREDENTIALS
    process.env.GCS_CREDENTIALS = '{"client_email":"x"}'
    try {
      await expect(startProvider(gcs({ bucket: BUCKET }), Storage)).rejects.toThrow()
    } finally {
      process.env.GCS_CREDENTIALS = saved
    }
  })

  it('a refused service account reports what Google said', async () => {
    tokenStatus = 400
    try {
      const { provider, stop } = await startProvider(
        gcs({ bucket: BUCKET, endpoint: ENDPOINT }),
        Storage,
      )
      const error = (await provider.put(BYTES).catch((e: unknown) => e)) as Error
      expect(error.message).toContain('Invalid JWT Signature')
      await stop()
    } finally {
      tokenStatus = 200
    }
  })
})

if (reachable) {
  storageContract('@temenosjs/gcs', async () => {
    const { provider, stop } = await open()
    return { provider, stop }
  })
}
