import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { Storage } from 'temenos'
import { startProvider } from 'temenos/testing/contracts'
import { s3 } from '../src'
import { keyProblem } from '../src/key'

// A local server that records every request path: no S3 service is needed.
const paths: string[] = []
let server: ReturnType<typeof Bun.serve>
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      paths.push(new URL(request.url).pathname)
      return new Response(null, { status: 204 })
    },
  })
  process.env.S3_ACCESS_KEY_ID = 'test'
  process.env.S3_SECRET_ACCESS_KEY = 'test-secret'
})
afterAll(() => server.stop(true))

const REFUSED = [
  '',
  '..',
  '../other-bucket/a.png',
  'videos/../../other-bucket/a.csv',
  'videos/../members/a.png',
  'videos/./a.mp4',
  '/videos/a.mp4',
  'videos\\..\\a.mp4',
  'videos/a\u0000.mp4',
  'videos/a\r\n.mp4',
  `videos/${'a'.repeat(1024)}`,
]

describe('@temenosjs/s3 keys', () => {
  const open = () =>
    startProvider(s3({ bucket: 'library', endpoint: `http://localhost:${server.port}` }), Storage)

  it('refuses a key that is not a plain relative path, before any request', async () => {
    const { provider, stop } = await open()
    for (const key of REFUSED) {
      await expect(provider.get(key)).rejects.toThrow('not a valid object key')
      await expect(provider.delete(key)).rejects.toThrow('not a valid object key')
      await expect(provider.put(new Uint8Array([1]), { key })).rejects.toThrow(
        'not a valid object key',
      )
      await expect(provider.signedUrl(key)).rejects.toThrow('not a valid object key')
      await expect(provider.presignUpload?.(key)).rejects.toThrow('not a valid object key')
    }
    expect(paths).toEqual([])
    await stop()
  })

  it('requests and links for accepted keys stay inside the bucket', async () => {
    const { provider, stop } = await open()
    for (const key of ['a.png', 'videos/a b.mp4', 'covers/..x/a']) {
      await provider.delete(key)
      paths.push(new URL(await provider.signedUrl(key)).pathname)
    }
    expect(paths).toHaveLength(6)
    for (const path of paths) {
      expect(path).toStartWith('/library/')
      expect(path.split('/')).not.toContain('..')
    }
    await stop()
  })

  it('keyProblem() accepts the names an object store allows', () => {
    for (const key of ['a', 'covers/a.png', 'covers/..a', 'a..b/c', 'covers/日本語.png']) {
      expect(keyProblem(key)).toBeUndefined()
    }
  })
})
