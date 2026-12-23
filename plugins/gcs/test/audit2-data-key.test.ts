import { afterEach, describe, expect, it } from 'bun:test'
import { Storage } from 'temenos'
import { startProvider } from 'temenos/testing/contracts'
import { gcs } from '../src'
import { keyProblem } from '../src/key'

// No service needed: the requests the provider would send are captured.
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function capture(): string[] {
  const urls: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(input instanceof Request ? input.url : String(input))
    return new Response(null, { status: 404 })
  }) as typeof fetch
  return urls
}

const REFUSED = [
  '',
  '..',
  '../other-bucket/a.png',
  'videos/../../other-bucket/a.csv',
  'videos/./a.mp4',
  '/videos/a.mp4',
  'videos\\..\\a.mp4',
  'videos/a\u0000.mp4',
  `videos/${'a'.repeat(1024)}`,
]

describe('@temenosjs/gcs keys', () => {
  const open = () =>
    startProvider(gcs({ bucket: 'library', endpoint: 'http://gcs.test:4443' }), Storage)

  it('refuses a key that is not a plain relative path, before any request', async () => {
    const urls = capture()
    const { provider, stop } = await open()
    for (const key of REFUSED) {
      const refused = { status: 400, message: expect.stringContaining('Not a valid object name') }
      await expect(provider.get(key)).rejects.toMatchObject(refused)
      await expect(provider.delete(key)).rejects.toMatchObject(refused)
      await expect(provider.put(new Uint8Array([1]), { key })).rejects.toMatchObject(refused)
      await expect(provider.signedUrl(key)).rejects.toMatchObject(refused)
      await expect(provider.presignUpload?.(key)).rejects.toMatchObject(refused)
    }
    expect(urls).toEqual([])
    await stop()
  })

  it('an accepted key is one encoded object name inside the bucket', async () => {
    const urls = capture()
    const { provider, stop } = await open()
    await provider.get('videos/a b.mp4')
    await provider.delete('covers/..x/a')
    expect(urls.map((u) => new URL(u).pathname)).toEqual([
      '/storage/v1/b/library/o/videos%2Fa%20b.mp4',
      '/storage/v1/b/library/o/covers%2F..x%2Fa',
    ])
    await stop()
  })

  it('keyProblem() accepts the names an object store allows', () => {
    for (const key of ['a', 'covers/a.png', 'covers/..a', 'a..b/c', 'covers/日本語.png']) {
      expect(keyProblem(key)).toBeUndefined()
    }
  })
})
