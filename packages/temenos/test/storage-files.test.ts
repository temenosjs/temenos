import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AnyElysia } from 'elysia'
import { createApp, Database, definePlugin, storage, transaction } from '../src'
import { getContext } from '../src/context'
import type { FileRecord, FilesStore } from '../src/plugins/contracts'
import { stripMetadata } from '../src/storage/strip'

const quiet = { logger: { level: 'silent' as const } }
// a real 1x1 PNG
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)
const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'temenos-files-'))
  process.env.STORAGE_DIR = dir
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')
})
afterAll(async () => {
  delete process.env.STORAGE_DIR
  delete process.env.ENCRYPTION_KEY
  await rm(dir, { recursive: true, force: true })
})

const png = (...chunks: [string, number[]][]) => {
  // signature + IHDR + the given chunks + IEND; CRCs are not checked by the stripper
  const chunk = (name: string, data: number[]) => [
    0,
    0,
    0,
    data.length,
    ...[...name].map((c) => c.charCodeAt(0)),
    ...data,
    0,
    0,
    0,
    0,
  ]
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
    ...chunks.flatMap(([n, d]) => chunk(n, d)),
    ...chunk('IEND', []),
  ])
}

describe('stripMetadata()', () => {
  it('removes EXIF and comments from a JPEG but keeps JFIF, colour profile and the image', () => {
    const seg = (marker: number, body: number[]) => [0xff, marker, 0, body.length + 2, ...body]
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      ...seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0]), // JFIF
      ...seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, 1, 2, 3]), // Exif (GPS lives here)
      ...seg(0xe2, [0x49, 0x43, 0x43, 0x5f]), // ICC profile
      ...seg(0xfe, [0x68, 0x69]), // comment
      0xff,
      0xda,
      0,
      4,
      1,
      2,
      9,
      9,
      9,
      0xff,
      0xd9, // scan + image data
    ])
    const out = stripMetadata(jpeg, 'image/jpeg')
    const s = text(out)
    expect(s).not.toContain('Exif')
    expect(s).toContain('JFIF')
    expect(s).toContain('ICC_')
    expect(out.subarray(-9)).toEqual(jpeg.subarray(-9)) // the scan is byte for byte the same
    expect(out.length).toBeLessThan(jpeg.length)
  })

  it('removes text, time and EXIF chunks from a PNG and keeps the rest', () => {
    const input = png(
      ['tEXt', [0x41, 0, 0x42]],
      ['eXIf', [1, 2, 3]],
      ['tIME', [0, 0, 0, 0, 0, 0, 0]],
      ['IDAT', [8, 9]],
    )
    const s = text(stripMetadata(input, 'image/png'))
    expect(s).not.toContain('tEXt')
    expect(s).not.toContain('eXIf')
    expect(s).not.toContain('tIME')
    expect(s).toContain('IHDR')
    expect(s).toContain('IDAT')
    expect(s).toContain('IEND')
  })

  it('removes EXIF and XMP chunks from a WebP, fixes the size and the VP8X flags', () => {
    const chunk = (name: string, data: number[]) => {
      const padded = data.length % 2 ? [...data, 0] : data
      return [...[...name].map((c) => c.charCodeAt(0)), data.length, 0, 0, 0, ...padded]
    }
    const body = [
      ...[...'WEBP'].map((c) => c.charCodeAt(0)),
      ...chunk('VP8X', [0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      ...chunk('EXIF', [1, 2, 3]),
      ...chunk('XMP ', [4, 5]),
      ...chunk('VP8 ', [7, 7, 7, 7]),
    ]
    const webp = new Uint8Array([
      ...[...'RIFF'].map((c) => c.charCodeAt(0)),
      body.length,
      0,
      0,
      0,
      ...body,
    ])
    const out = stripMetadata(webp, 'image/webp')
    const s = text(out)
    expect(s).not.toContain('EXIF')
    expect(s).not.toContain('XMP ')
    expect(s).toContain('VP8 ')
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8)
    expect(out[20]).toBe(0) // VP8X: EXIF and XMP flags cleared
  })

  it('leaves other types, and files that do not parse, alone', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7')
    expect(stripMetadata(pdf, 'application/pdf')).toBe(pdf)
    const broken = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1])
    expect(stripMetadata(broken, 'image/jpeg')).toBe(broken)
  })
})

function appWith(body: () => Promise<unknown>, options = {}, ...plugins: AnyElysia[]) {
  let app = createApp({ ...quiet, ...options })
  for (const p of plugins) app = app.use(p) as unknown as typeof app
  return app.post('/run', async ({ set }) => {
    try {
      return { ok: await body() }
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
const filesOnDisk = async () =>
  (await readdir(join(dir, 'files'), { recursive: true }).catch(() => [])).length

describe('storage.put({ stripMetadata })', () => {
  it('stores the file without its metadata and reports the stored size', async () => {
    const input = png(['tEXt', [0x41, 0, 0x42]], ['IDAT', [8, 9]])
    const app = appWith(async () => {
      const stored = await storage.put(
        new Blob([input as unknown as ArrayBuffer], { type: 'image/png' }),
        { stripMetadata: true },
      )
      const back = await storage.get(stored.key)
      return {
        size: stored.size,
        text: text(new Uint8Array((await back?.arrayBuffer()) ?? new ArrayBuffer(0))),
      }
    })
    const { body } = await post(app)
    expect(body.ok.text).not.toContain('tEXt')
    expect(body.ok.size).toBeLessThan(input.length)
  })
})

describe('storage.put({ pii })', () => {
  it('stores ciphertext, reads back plaintext and type, and refuses a signed link', async () => {
    const app = appWith(async () => {
      const stored = await storage.put(
        new Blob([PNG as unknown as ArrayBuffer], { type: 'image/png' }),
        { pii: true, folder: 'ids' },
      )
      const back = await storage.get(stored.key)
      let link = ''
      try {
        await storage.signedUrl(stored.key)
      } catch (error) {
        link = (error as Error).message
      }
      return {
        key: stored.key,
        type: back?.type,
        same: Buffer.from((await back?.arrayBuffer()) ?? new ArrayBuffer(0)).equals(
          Buffer.from(PNG),
        ),
        link,
      }
    })
    const { body } = await post(app)
    expect(body.ok.key).toMatch(/^ids\/[0-9a-f-]{36}\.enc$/)
    expect(body.ok).toMatchObject({ type: 'image/png', same: true })
    expect(body.ok.link).toContain('stored with pii: true')
    const onDisk = await readFile(join(dir, 'files', body.ok.key))
    expect(onDisk.subarray(0, 4).toString()).toBe('TMNE')
    expect(onDisk.includes(Buffer.from('IHDR'))).toBe(false) // no plaintext
  })

  it('still checks the real type before encrypting', async () => {
    const app = appWith(() =>
      storage.put(new Blob(['%PDF-1.7'], { type: 'application/pdf' }), {
        pii: true,
        allow: ['image/*'],
      }),
    )
    expect((await post(app)).status).toBe(415)
  })
})

describe('the scan hook', () => {
  const file = () => new Blob([PNG as unknown as ArrayBuffer], { type: 'image/png' })

  it('is told the file and its type, and lets a clean file through', async () => {
    const seen: { type: string; size: number; blob: number }[] = []
    const app = appWith(() => storage.put(file()), {
      storage: {
        scan: (blob: Blob, info: { contentType: string; size: number }) =>
          void seen.push({ type: info.contentType, size: info.size, blob: blob.size }),
      },
    })
    expect((await post(app)).status).toBe(201)
    expect(seen).toEqual([{ type: 'image/png', size: PNG.length, blob: PNG.length }])
  })

  it('rejects with 422 FILE_REJECTED when it returns false or throws, and stores nothing', async () => {
    const before = await filesOnDisk()
    for (const scan of [
      () => false,
      async () => {
        throw new Error('EICAR found')
      },
    ]) {
      const app = appWith(() => storage.put(file()), { storage: { scan } })
      const res = await post(app)
      expect(res.status).toBe(422)
      expect(res.body.error).toBe('FILE_REJECTED')
    }
    expect(await filesOnDisk()).toBe(before)
  })
})

/** A database with a files table in memory, and a transaction that really can roll back. */
function filesDb() {
  const rows = new Map<string, FileRecord & { confirmed: boolean; inTransaction: boolean }>()
  const store: FilesStore = {
    async record(file) {
      rows.set(file.key, { ...file, confirmed: false, inTransaction: getContext()?.tx != null })
    },
    async confirm(keys) {
      for (const key of keys) {
        const row = rows.get(key)
        if (row) row.confirmed = true
      }
    },
    async remove(key) {
      rows.delete(key)
    },
    async pending({ olderThan, limit }) {
      void olderThan
      return [...rows.values()]
        .filter((r) => !r.confirmed)
        .slice(0, limit)
        .map((r) => r.key)
    },
  }
  const plugin = definePlugin({
    name: 'fake-db',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        files: store,
        async transaction(fn) {
          return fn({})
        },
        ping: async () => {},
      }),
  })()
  return { rows, plugin }
}

describe('the files table', () => {
  const file = () => new Blob([PNG as unknown as ArrayBuffer], { type: 'image/png' })

  it('records a pending row with the owner, and storage.keep confirms it', async () => {
    const db = filesDb()
    let key = ''
    const app = appWith(
      async () => {
        key = (await storage.put(file(), { owner: { type: 'member', id: '42' } })).key
      },
      {},
      db.plugin,
    )
    await post(app)
    expect(db.rows.get(key)).toMatchObject({
      owner: { type: 'member', id: '42' },
      size: PNG.length,
      contentType: 'image/png',
      private: true,
      pii: false,
      confirmed: false,
    })
    const same = appWith(
      async () => {
        key = (await storage.put(file())).key
        await storage.keep(key)
      },
      {},
      db.plugin,
    )
    await post(same)
    expect(db.rows.get(key)?.confirmed).toBe(true)
  })

  it('confirms on commit inside transaction(), and leaves a rolled-back file pending', async () => {
    const db = filesDb()
    const keys: string[] = []
    const ok = appWith(
      () =>
        transaction(async () => {
          keys.push((await storage.put(file())).key)
          expect(db.rows.get(keys[0] as string)?.confirmed).toBe(false) // not yet: the transaction is open
        }),
      {},
      db.plugin,
    )
    await post(ok)
    const bad = appWith(
      () =>
        transaction(async () => {
          keys.push((await storage.put(file())).key)
          throw new Error('rollback')
        }),
      {},
      db.plugin,
    )
    await post(bad)
    expect(db.rows.get(keys[0] as string)?.confirmed).toBe(true)
    expect(db.rows.get(keys[1] as string)?.confirmed).toBe(false) // an orphan for the cleanup
  })

  it('writes the row outside the caller transaction, so a rollback cannot erase it', async () => {
    const db = filesDb()
    let key = ''
    const app = appWith(
      () =>
        transaction(async () => {
          key = (await storage.put(file())).key
        }),
      {},
      db.plugin,
    )
    await post(app)
    expect(db.rows.get(key)?.inTransaction).toBe(false)
  })

  it('delete removes the row too', async () => {
    const db = filesDb()
    let key = ''
    const app = appWith(
      async () => {
        key = (await storage.put(file())).key
        await storage.delete(key)
      },
      {},
      db.plugin,
    )
    await post(app)
    expect(db.rows.has(key)).toBe(false)
  })

  it('records pii and private flags', async () => {
    const db = filesDb()
    let key = ''
    const app = appWith(
      async () => {
        key = (await storage.put(file(), { pii: true })).key
      },
      {},
      db.plugin,
    )
    await post(app)
    expect(db.rows.get(key)).toMatchObject({ pii: true, private: true })
  })
})
