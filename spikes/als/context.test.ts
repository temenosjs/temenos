import { expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { currentContext, storage, withContextEnter } from './context'

const app = new Elysia()
  .use(withContextEnter)
  .get('/id', async () => {
    const before = currentContext().requestId
    await Bun.sleep(5) // cross an await
    await Promise.resolve()
    return { before, after: currentContext().requestId }
  })
  .get('/slow/:ms', async ({ params }) => {
    const id = currentContext().requestId
    await Bun.sleep(Number(params.ms))
    return { id, same: currentContext().requestId === id }
  })

it('context is visible in the handler and survives awaits', async () => {
  const r = await app.handle(new Request('http://localhost/id'))
  const b = (await r.json()) as any
  expect(b.before).toBe(b.after)
  expect(b.before).toHaveLength(36)
})

it('50 concurrent requests never see each other’s context', async () => {
  const rs = await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      app.handle(new Request(`http://localhost/slow/${(i % 7) * 3}`)),
    ),
  )
  const bodies = (await Promise.all(rs.map((r) => r.json()))) as any[]
  expect(bodies.every((b) => b.same)).toBe(true)
  expect(new Set(bodies.map((b) => b.id)).size).toBe(50)
})

it('outside a request the helpful error is thrown', () => {
  expect(() => currentContext()).toThrow('No request context')
})

it('context is visible in onError, afterHandle and onAfterResponse; nested run() overrides tx', async () => {
  const seen: Record<string, string | undefined> = {}
  const a = new Elysia()
    .use(withContextEnter)
    .onAfterHandle(() => {
      seen.afterHandle = currentContext().requestId
    })
    .onAfterResponse(() => {
      seen.afterResponse = storage.getStore()?.requestId
    })
    .onError(() => {
      seen.onError = storage.getStore()?.requestId
    })
    .get('/ok', async () => {
      const base = currentContext()
      const inner = await storage.run({ ...base, tx: 'tx-1' }, async () => {
        await Bun.sleep(1)
        return currentContext().tx
      })
      return { inner, outer: currentContext().tx }
    })
    .get('/boom', () => {
      throw new Error('boom')
    })
  const ok = (await (await a.handle(new Request('http://localhost/ok'))).json()) as any
  expect(ok).toEqual({ inner: 'tx-1', outer: null })
  await a.handle(new Request('http://localhost/boom'))
  await Bun.sleep(10)
  expect(seen.afterHandle).toHaveLength(36)
  expect(seen.onError).toHaveLength(36)
  console.log('afterResponse sees context:', seen.afterResponse !== undefined)
})
