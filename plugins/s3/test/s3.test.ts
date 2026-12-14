import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createApp, Storage, storage } from 'temenos'
import { startProvider, storageContract } from 'temenos/testing/contracts'
import { s3 } from '../src'

/** A tiny in-memory S3: path-style PUT, GET, HEAD and DELETE of `/bucket/key`. It does not check signatures. */
const objects = new Map<string, { bytes: Uint8Array; type: string; acl: string | null }>()
const seen: { method: string; url: URL; headers: Headers }[] = []
let server: ReturnType<typeof Bun.serve>

const missing = () =>
  new Response(
    '<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>',
    {
      status: 404,
      headers: { 'content-type': 'application/xml' },
    },
  )

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      seen.push({ method: request.method, url, headers: request.headers })
      const path = decodeURIComponent(url.pathname.replace(/^\/library\//, ''))
      if (request.method === 'PUT') {
        objects.set(path, {
          bytes: new Uint8Array(await request.arrayBuffer()),
          type: request.headers.get('content-type') ?? 'application/octet-stream',
          acl: request.headers.get('x-amz-acl'),
        })
        return new Response(null, { status: 200, headers: { etag: '"x"' } })
      }
      const found = objects.get(path)
      if (request.method === 'DELETE') {
        objects.delete(path)
        return new Response(null, { status: 204 })
      }
      if (!found) return missing()
      const headers = {
        'content-type': found.type,
        'content-length': String(found.bytes.length),
        etag: '"x"',
        'last-modified': new Date().toUTCString(),
      }
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
      return new Response(found.bytes, { status: 200, headers })
    },
  })
  process.env.S3_ACCESS_KEY_ID = 'AKIATEST'
  process.env.S3_SECRET_ACCESS_KEY = 'secret'
})
afterAll(() => server.stop(true))

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const quiet = { logger: { level: 'silent' as const } }

function appWith(options: Record<string, unknown>, body: () => Promise<unknown>) {
  return createApp(quiet)
    .use(s3({ bucket: 'library', endpoint: `http://localhost:${server.port}`, ...options }))
    .post('/run', async ({ set }) => {
      try {
        return { ok: await body() }
      } catch (error) {
        set.status = (error as { status?: number }).status ?? 500
        return { error: (error as Error).message }
      }
    })
}
const run = async (app: { handle: (r: Request) => Promise<Response> }) =>
  (await app.handle(new Request('http://localhost/run', { method: 'POST' }))).json() as Promise<{
    ok?: any
    error?: string
  }>

describe('@temenosjs/s3 (against an in-memory S3)', () => {
  it('stores through storage.put with the checked type, and reads and deletes it', async () => {
    const app = appWith({}, async () => {
      const stored = await storage.put(PNG, { folder: 'covers', allow: ['image/png'] })
      const blob = await storage.get(stored.key)
      const bytes = new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0))
      await storage.delete(stored.key)
      return {
        key: stored.key,
        type: blob?.type,
        same: bytes.join() === PNG.join(),
        after: await storage.get(stored.key),
      }
    })
    const { ok } = await run(app)
    expect(ok.key).toMatch(/^covers\/[0-9a-f-]{36}\.png$/)
    expect(ok).toMatchObject({ type: 'image/png', same: true, after: null })
  })

  it('a missing key is null, not an error', async () => {
    const app = appWith({}, () => storage.get('covers/none.png'))
    expect((await run(app)).ok).toBeNull()
  })

  it('signedUrl and presignUpload return signed URLs for the bucket', async () => {
    const app = appWith({}, async () => ({
      get: await storage.signedUrl('covers/a.png', { expiresIn: 60 }),
      up: await storage.presignUpload({
        folder: 'covers',
        contentType: 'image/png',
        expiresIn: 120,
      }),
    }))
    const { ok } = await run(app)
    const get = new URL(ok.get)
    expect(get.pathname).toBe('/library/covers/a.png')
    expect(get.searchParams.get('X-Amz-Expires')).toBe('60')
    expect(get.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    expect(ok.up.key).toMatch(/^covers\/[0-9a-f-]{36}\.png$/)
    const up = new URL(ok.up.url)
    expect(up.pathname).toBe(`/library/${ok.up.key}`)
    expect(up.searchParams.get('X-Amz-Expires')).toBe('120')
  })

  it('a presigned upload URL really accepts a PUT', async () => {
    const app = appWith({}, () => storage.presignUpload({ contentType: 'image/png' }))
    const { ok } = await run(app)
    const res = await fetch(ok.url, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: PNG,
    })
    expect(res.status).toBe(200)
    expect(objects.get(ok.key)?.bytes.length).toBe(PNG.length)
  })

  it('public files get the public-read ACL only when publicRead is on', async () => {
    const make = (options: Record<string, unknown>) =>
      appWith(options, async () => (await storage.put(PNG, { private: false })).key)
    const off = (await run(make({}))).ok as string
    const on = (await run(make({ publicRead: true }))).ok as string
    expect(objects.get(off)?.acl).toBeNull()
    expect(objects.get(on)?.acl).toBe('public-read')
  })
})

storageContract('@temenosjs/s3 (in-memory S3)', async () => {
  const { provider, stop } = await startProvider(
    s3({ bucket: 'library', endpoint: `http://localhost:${server.port}`, publicRead: true }),
    Storage,
  )
  return { provider, stop }
})
