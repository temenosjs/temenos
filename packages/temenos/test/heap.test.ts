// ADR-191: what fills the memory of a running app.
import { afterEach, describe, expect, it } from 'bun:test'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createApp, type OperationsOptions } from '../src'

const token = 'a-long-heap-token-of-32-characters'
const make = (heap: OperationsOptions['heap']) =>
  createApp({ logger: { level: 'silent' }, ops: { heap: heap as never } })
const get = (app: ReturnType<typeof make>, path: string, given?: string) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      headers: given ? { authorization: `Bearer ${given}` } : {},
    }),
  )
afterEach(() => {
  delete process.env.HEAP_TOKEN
})

describe('ops.heap', () => {
  it('is off by default', async () => {
    const app = createApp({ logger: { level: 'silent' } })
    expect((await app.handle(new Request('http://localhost/heap'))).status).toBe(404)
  })

  it('refuses to start without a token, and takes HEAP_TOKEN', async () => {
    expect(() => make(true)).toThrow('HEAP_TOKEN')
    process.env.HEAP_TOKEN = 'a-long-heap-token'
    expect(() => make(true)).toThrow('at least 32')
    process.env.HEAP_TOKEN = token
    expect((await get(make(true), '/heap', token)).status).toBe(200)
  })

  it('needs the token on both routes', async () => {
    const app = make({ token })
    expect((await get(app, '/heap')).status).toBe(401)
    expect((await get(app, '/heap/snapshot', 'another-token')).status).toBe(401)
  })

  it('counts live objects by type', async () => {
    class OverdueLoan {
      id = 1
    }
    const app = make({ token, path: '/_heap' })
    const kept = Array.from({ length: 30_000 }, () => new OverdueLoan())
    const body = (await (await get(app, '/_heap', token)).json()) as {
      heapBytes: number
      objects: number
      types: { type: string; count: number }[]
    }
    expect(body.heapBytes).toBeGreaterThan(0)
    expect(body.objects).toBeGreaterThan(kept.length)
    expect(body.types.length).toBeLessThanOrEqual(50)
    expect(body.types.some((t) => t.count >= 30_000)).toBe(true)
  })

  it('downloads a snapshot DevTools reads, and leaves no file behind', async () => {
    const res = await get(make({ token }), '/heap/snapshot', token)
    expect(res.headers.get('content-disposition')).toMatch(/heap-.*\.heapsnapshot/)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const snapshot = (await res.json()) as { snapshot: { node_count: number }; nodes: number[] }
    expect(snapshot.snapshot.node_count).toBeGreaterThan(1000)
    expect(snapshot.nodes.length).toBeGreaterThan(1000)
    await Bun.sleep(20)
    const left = (await readdir(tmpdir())).filter((f) => /^temenos-.*heapsnapshot$/.test(f))
    expect(left).toEqual([])
  }, 60_000)
})
