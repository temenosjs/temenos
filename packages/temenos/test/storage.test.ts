import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, storage } from '../src'
import { sniff } from '../src/storage/sniff'
import { testApp } from '../src/testing'

const quiet = { logger: { level: 'silent' as const } }
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const PDF = new TextEncoder().encode('%PDF-1.7\n%âãÏÓ\n')
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0, 0, 0])

describe('sniff()', () => {
  it('recognises common types by their first bytes', () => {
    expect(sniff(PNG)).toBe('image/png')
    expect(sniff(PDF)).toBe('application/pdf')
    expect(sniff(JPEG)).toBe('image/jpeg')
    expect(sniff(new Uint8Array([0x50, 0x4b, 3, 4, 0]))).toBe('application/zip')
    expect(sniff(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(
      sniff(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])),
    ).toBe('video/mp4')
    expect(sniff(new TextEncoder().encode('title,author\nEmma,Austen\n'))).toBe('text/plain')
    expect(sniff(new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="x"/>'))).toBe(
      'image/svg+xml',
    )
  })
  it('gives nothing for unknown binary data', () => {
    expect(sniff(EXE)).toBeUndefined()
    expect(sniff(new Uint8Array([]))).toBeUndefined()
  })
})

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'temenos-storage-'))
  process.env.STORAGE_DIR = dir
})
afterAll(async () => {
  delete process.env.STORAGE_DIR
  await rm(dir, { recursive: true, force: true })
})

/** An app whose route runs `body` and returns what it gives back (or the error's status and code). */
function appWith(body: (request: Request) => Promise<unknown>) {
  return createApp(quiet).post('/run', async ({ request, set }) => {
    try {
      return { ok: await body(request) }
    } catch (error) {
      const e = error as { status?: number; code?: string; message?: string }
      set.status = e.status ?? 500
      return { error: e.code ?? e.message }
    }
  })
}
const post = async (app: { handle: (r: Request) => Promise<Response> }) => {
  const res = await app.handle(new Request('http://localhost/run', { method: 'POST' }))
  return { status: res.status, body: (await res.json()) as { ok?: any; error?: string } }
}
const file = (bytes: Uint8Array, type = '') => new Blob([bytes as unknown as ArrayBuffer], { type })

describe('storage.put()', () => {
  it('stores under a random key with the folder and an extension, and reports size and type', async () => {
    const app = appWith(() => storage.put(file(PNG, 'image/png'), { folder: 'covers' }))
    const { body } = await post(app)
    expect(body.ok.key).toMatch(/^covers\/[0-9a-f-]{36}\.png$/)
    expect(body.ok).toMatchObject({ size: PNG.length, contentType: 'image/png' })
  })

  it('rejects a type that is not allowed, by the real bytes (415)', async () => {
    // a PDF renamed .png, declared as png: the bytes say pdf
    const lying = appWith(() => storage.put(file(PDF, 'image/png'), { allow: ['image/*'] }))
    expect((await post(lying)).status).toBe(415)
    // honest, but not allowed
    const wrong = appWith(() => storage.put(file(PDF, 'application/pdf'), { allow: ['image/*'] }))
    const res = await post(wrong)
    expect(res.status).toBe(415)
    expect(res.body.error).toBe('UNSUPPORTED_MEDIA_TYPE')
    // unknown bytes cannot be verified
    const unknown = appWith(() => storage.put(file(EXE, 'image/png'), { allow: ['image/*'] }))
    expect((await post(unknown)).status).toBe(415)
    // allowed
    const fine = appWith(() =>
      storage.put(file(PDF, 'application/pdf'), { allow: ['application/pdf'] }),
    )
    expect((await post(fine)).status).toBe(201)
  })

  it('rejects a declared type that disagrees with the bytes even with no allow list', async () => {
    const app = appWith(() => storage.put(file(PDF, 'image/png')))
    expect((await post(app)).status).toBe(415)
  })

  it('accepts a docx declared for a zip, and csv declared for text', async () => {
    const zip = new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])
    const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    const a = appWith(() => storage.put(file(zip, docx), { allow: [docx] }))
    expect((await post(a)).body.ok).toMatchObject({ contentType: docx })
    const b = appWith(() =>
      storage.put(file(new TextEncoder().encode('a,b\n1,2\n'), 'text/csv'), {
        allow: ['text/csv'],
      }),
    )
    expect((await post(b)).body.ok).toMatchObject({ contentType: 'text/csv' })
  })

  it('rejects a file over maxSize (413)', async () => {
    const app = appWith(() => storage.put(file(PNG, 'image/png'), { maxSize: 5 }))
    const res = await post(app)
    expect(res.status).toBe(413)
    expect(res.body.error).toBe('PAYLOAD_TOO_LARGE')
  })

  it('rejects a bad folder', async () => {
    const app = appWith(() => storage.put(file(PNG), { folder: '../etc' }))
    expect((await post(app)).status).toBe(500)
  })

  it('works with a plain Uint8Array', async () => {
    const app = appWith(() => storage.put(PNG, { allow: ['image/png'] }))
    expect((await post(app)).body.ok.contentType).toBe('image/png')
  })

  it('outside a request or job it explains itself', async () => {
    await expect(storage.put(PNG)).rejects.toThrow('was called outside a request or job')
  })
})

describe('local provider and /_storage', () => {
  const app = createApp(quiet).post('/make', async ({ query }) => {
    const q = query as Record<string, string>
    const stored = await storage.put(
      file(
        q.kind === 'svg' ? new TextEncoder().encode('<svg xmlns="x"></svg>') : PNG,
        q.kind === 'svg' ? 'image/svg+xml' : 'image/png',
      ),
      {
        private: q.private !== 'false',
      },
    )
    return {
      key: stored.key,
      url: await storage.signedUrl(
        stored.key,
        q.expires ? { expiresIn: Number(q.expires) } : undefined,
      ),
    }
  })
  const make = async (query = '') =>
    (await (
      await app.handle(new Request(`http://localhost/make${query}`, { method: 'POST' }))
    ).json()) as { key: string; url: string }
  const get = (url: string) => app.handle(new Request(`http://localhost${url}`))

  it('serves a private file through its signed link, with safe headers', async () => {
    const { url } = await make()
    expect(url).toMatch(/^\/_storage\/[0-9a-f-]{36}\.png\?expires=\d+&sig=[0-9a-f]{64}$/)
    const res = await get(url)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    // the frontend on its own origin may show it in an <img>; the app's other answers stay same-origin
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG)
  })

  it('refuses a private file with no signature, a wrong one, another key, or after expiry (403)', async () => {
    const { key, url } = await make()
    expect((await get(`/_storage/${key}`)).status).toBe(403)
    // change the first character of the signature (to a different one, whatever it was)
    expect(
      (await get(url.replace(/sig=(.)/, (_, c) => `sig=${c === '0' ? '1' : '0'}`))).status,
    ).toBe(403)
    const other = await make()
    const stolen = `/_storage/${other.key}${url.slice(url.indexOf('?'))}`
    expect((await get(stolen)).status).toBe(403)
    const expired = await make('?expires=-10')
    const res = await get(expired.url)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { message: string }).message).toContain('expired')
  })

  it('serves a public file without a signature, and a missing file is 404', async () => {
    const { key, url } = await make('?private=false')
    expect(url).toBe(`/_storage/${key}`)
    const res = await get(url)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('public')
    expect((await get('/_storage/covers/none.png')).status).toBe(404)
  })

  it('never serves outside the storage directory', async () => {
    for (const path of [
      '/_storage/../package.json',
      '/_storage/%2e%2e/package.json',
      '/_storage/a/../../x',
    ]) {
      const res = await get(path)
      expect([403, 404]).toContain(res.status)
    }
  })

  it('serves html and svg as downloads, never inline', async () => {
    const { url } = await make('?kind=svg&private=false')
    const res = await get(url)
    expect(res.headers.get('content-disposition')).toBe('attachment')
  })

  it('deletes: the file and its link are gone', async () => {
    const { key, url } = await make('?private=false')
    const gone = createApp(quiet).post('/del', async () => {
      await storage.delete(key)
      await storage.delete(key) // twice is fine
      return { gone: (await storage.get(key)) === null }
    })
    expect(
      await (await gone.handle(new Request('http://localhost/del', { method: 'POST' }))).json(),
    ).toEqual({ gone: true })
    expect((await get(url)).status).toBe(404)
  })

  it('presignUpload explains that local storage has none', async () => {
    const a = appWith(() => storage.presignUpload({ contentType: 'image/png' }))
    const res = await post(a)
    expect(res.status).toBe(500)
  })
})

describe('storage in tests', () => {
  it('testApp uses its in-memory storage instead of the disk', async () => {
    const app = appWith(() => storage.put(file(PNG, 'image/png'), { folder: 'covers' }))
    const t = testApp(app)
    const { body } = await post(app)
    expect(t.storage.files.has(body.ok.key)).toBe(true)
    await t.stop()
  })
})
