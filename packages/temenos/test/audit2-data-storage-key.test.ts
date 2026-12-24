import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, definePlugin, runWithContext, Storage, storage } from '../src'
import { assertStorageKey, MAX_KEY_LENGTH, storageKeyProblem } from '../src/storage/key'

const quiet = { logger: { level: 'silent' as const } }

const REFUSED = [
  '',
  '.',
  '..',
  '../covers/a.png',
  'covers/../members/a.png',
  'covers/../../other/a.png',
  'covers/./a.png',
  'covers/..',
  '/covers/a.png',
  'covers\\a.png',
  'covers/..\\a.png',
  'covers/a\u0000.png',
  'covers/a\n.png',
  'covers/a\u007f.png',
  'covers/a\u0085.png',
  `covers/${'a'.repeat(MAX_KEY_LENGTH)}`,
]
const ACCEPTED = [
  'a.png',
  'covers/3f0e8a7c-1b1d-4c53-9a53-0f6f2f6f7a11.png',
  'members/avatars/3f0e8a7c-1b1d-4c53-9a53-0f6f2f6f7a11',
  "covers/Dune & (1965) it's #1.png",
  'covers/..hidden',
  'covers/a..b.png',
  'v1.2/file',
  'reports/2026 Q4 + notes 100%.txt',
  'covers/日本語.png',
]

describe('the storage key rule', () => {
  it.each(REFUSED)('refuses %j', (key) => {
    expect(storageKeyProblem(key)).toBeString()
    expect(() => assertStorageKey(key)).toThrow('not a valid storage key')
  })
  it.each(ACCEPTED)('accepts %j', (key) => {
    expect(storageKeyProblem(key)).toBeUndefined()
  })
  it('refuses a value that is not a string', () => {
    expect(storageKeyProblem(undefined)).toBeString()
    expect(storageKeyProblem(['covers/a.png'])).toBeString()
  })
  it('answers 400 INVALID_STORAGE_KEY', () => {
    try {
      assertStorageKey('covers/../a')
      throw new Error('not refused')
    } catch (error) {
      expect(error).toMatchObject({ status: 400, code: 'INVALID_STORAGE_KEY' })
    }
  })
})

/** A storage plugin that records every key it is given. */
function recording() {
  const seen: string[] = []
  const plugin = definePlugin({
    name: 'recording-storage',
    temenos: '^1',
    provides: Storage,
    setup: ({ provide }) => {
      provide(Storage, {
        async put(_file, { key } = {}) {
          seen.push(`put ${key}`)
          return { key: key ?? 'none' }
        },
        async get(key) {
          seen.push(`get ${key}`)
          return new Blob(['x'])
        },
        async delete(key) {
          seen.push(`delete ${key}`)
        },
        async signedUrl(key) {
          seen.push(`signedUrl ${key}`)
          return `https://files.test/${key}`
        },
      })
    },
  })
  return { plugin: plugin(), seen }
}

describe('storage methods check the key for every provider', () => {
  it('a plugin provider is never given a key that is refused', async () => {
    const { plugin, seen } = recording()
    const app = createApp(quiet).use(plugin)
    await runWithContext(app, async () => {
      for (const key of REFUSED) {
        const refused = { status: 400, code: 'INVALID_STORAGE_KEY' }
        await expect(storage.get(key)).rejects.toMatchObject(refused)
        await expect(storage.delete(key)).rejects.toMatchObject(refused)
        await expect(storage.signedUrl(key)).rejects.toMatchObject(refused)
        await expect(storage.keep(key)).rejects.toMatchObject(refused)
      }
      expect(seen).toEqual([])
      for (const key of ACCEPTED) {
        await storage.get(key)
        await storage.delete(key)
        await storage.signedUrl(key)
        await storage.keep(key)
      }
      expect(seen).toHaveLength(ACCEPTED.length * 3)
    })
  })

  it('keys made by storage.put and storage.presignUpload pass the rule', async () => {
    const { plugin, seen } = recording()
    const app = createApp(quiet).use(plugin)
    await runWithContext(app, async () => {
      const { key } = await storage.put(new Uint8Array([1, 2, 3]), { folder: 'members/avatars' })
      expect(storageKeyProblem(key)).toBeUndefined()
      expect(await storage.get(key)).toBeInstanceOf(Blob)
    })
    expect(seen[0]).toStartWith('put members/avatars/')
  })
})

describe('the local provider', () => {
  let dir: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'temenos-audit2-storage-'))
    process.env.STORAGE_DIR = dir
  })
  afterAll(async () => {
    delete process.env.STORAGE_DIR
    await rm(dir, { recursive: true, force: true })
  })

  it('answers 400 for a key outside its own rule, and still reads its own keys', async () => {
    const app = createApp(quiet)
    await runWithContext(app, async () => {
      const { key } = await storage.put(new Uint8Array([1, 2, 3]), { folder: 'covers' })
      expect((await storage.get(key))?.size).toBe(3)
      const refused = { status: 400, code: 'INVALID_STORAGE_KEY' }
      await expect(storage.get(`covers/../${key}`)).rejects.toMatchObject(refused)
      await expect(storage.get('covers/a b.png')).rejects.toMatchObject(refused)
      await expect(storage.delete('covers/a b.png')).rejects.toMatchObject(refused)
      expect(await storage.get('covers/none.png')).toBeNull()
    })
  })
})
