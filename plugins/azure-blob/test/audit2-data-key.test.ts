import { afterEach, describe, expect, it } from 'bun:test'
import { Storage } from 'temenos'
import { startProvider } from 'temenos/testing/contracts'
import { azureBlob } from '../src'
import { keyProblem } from '../src/key'

// No service needed: the requests the provider would send are captured.
process.env.AZURE_STORAGE_ACCOUNT ??= 'devstoreaccount1'
process.env.AZURE_STORAGE_KEY ??= Buffer.from('a-key-for-tests-only').toString('base64')

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** Replaces `fetch` and returns the paths requested. */
function capture(): string[] {
  const paths: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    paths.push(new URL(input instanceof Request ? input.url : String(input)).pathname)
    return new Response(null, { status: 404 })
  }) as typeof fetch
  return paths
}

const REFUSED = [
  '',
  '..',
  '../library-files/a.png',
  'videos/../../payroll-private/a.csv',
  'videos/../members/a.png',
  'videos/./a.mp4',
  '/videos/a.mp4',
  'videos\\..\\a.mp4',
  'videos/a\u0000.mp4',
  'videos/a\r\n.mp4',
  `videos/${'a'.repeat(1024)}`,
]

describe.each([
  ['an emulator endpoint', 'http://127.0.0.1:10000/devstoreaccount1'],
  ['the account host', undefined],
])('@temenosjs/azure-blob keys, %s', (_name, endpoint) => {
  const open = () =>
    startProvider(azureBlob({ container: 'library-files', ...(endpoint && { endpoint }) }), Storage)
  const prefix = endpoint ? '/devstoreaccount1/library-files/' : '/library-files/'

  it('refuses a key that is not a plain relative path, before any request', async () => {
    const paths = capture()
    const { provider, stop } = await open()
    for (const key of REFUSED) {
      const refused = { name: 'AzureBlobError', status: 400, retryable: false }
      await expect(provider.get(key)).rejects.toMatchObject(refused)
      await expect(provider.delete(key)).rejects.toMatchObject(refused)
      await expect(provider.put(new Uint8Array([1]), { key })).rejects.toMatchObject(refused)
      await expect(provider.signedUrl(key)).rejects.toMatchObject(refused)
      await expect(provider.presignUpload?.(key)).rejects.toMatchObject(refused)
    }
    expect(paths).toEqual([])
    await stop()
  })

  it('every request and link stays inside the configured container', async () => {
    const paths = capture()
    const { provider, stop } = await open()
    const keys = [
      'a.png',
      'videos/a b.mp4',
      "covers/Dune & (1965) it's #1.png",
      'covers/..x/%2e%2e/a',
    ]
    for (const key of keys) {
      await provider.get(key)
      await provider.delete(key)
      paths.push(new URL(await provider.signedUrl(key)).pathname)
      paths.push(new URL((await provider.presignUpload?.(key))?.url ?? '').pathname)
    }
    expect(paths).toHaveLength(keys.length * 4)
    for (const path of paths) {
      expect(path).toStartWith(prefix)
      expect(path.split('/')).not.toContain('..')
    }
    expect(paths[4]).toBe(`${prefix}videos/a%20b.mp4`)
    await stop()
  })
})

describe('keyProblem()', () => {
  it('accepts the names an object store allows', () => {
    for (const key of ['a', 'covers/a.png', 'covers/..a', 'a..b/c', 'covers/日本語.png']) {
      expect(keyProblem(key)).toBeUndefined()
    }
  })
})
