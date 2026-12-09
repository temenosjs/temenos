import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { currentUser, getContext, requireContext, setUser } from '../src/context'
import { requestContext } from '../src/elysia/context'

const get = (
  app: { handle: (r: Request) => Response | Promise<Response> },
  path: string,
  headers: Record<string, string> = {},
) => app.handle(new Request(`http://localhost${path}`, { headers }))

// A fixture "service": plain object, no request parameter, reads the context.
const auditService = {
  describe: () => ({
    requestId: requireContext('audit').requestId,
    user: currentUser()?.id ?? null,
  }),
}

const makeApp = () =>
  new Elysia()
    .use(requestContext)
    .onBeforeHandle(({ headers }) => {
      const who = headers['x-user']
      if (who) setUser({ id: who })
    })
    .get('/who', () => auditService.describe())
    .get('/slow/:ms', async ({ params }) => {
      const before = requireContext('slow').requestId
      await Bun.sleep(Number(params.ms))
      return { same: requireContext('slow').requestId === before, id: before }
    })
    .get('/boom', () => {
      throw new Error('boom')
    })

describe('requestContext plugin', () => {
  it('gives every request a context visible to services without a request parameter', async () => {
    const r = await get(makeApp(), '/who', { 'x-user': 'member-1' })
    const body = (await r.json()) as { requestId: string; user: string | null }
    expect(body.user).toBe('member-1')
    expect(body.requestId).toMatch(/^[a-z0-9]{6,20}$/)
  })

  it('currentUser() is null on a route nobody logged in to', async () => {
    const body = (await (await get(makeApp(), '/who')).json()) as { user: string | null }
    expect(body.user).toBeNull()
  })

  it('reuses a valid incoming x-request-id and echoes it in the response header', async () => {
    const r = await get(makeApp(), '/who', { 'x-request-id': 'trace-42' })
    expect(r.headers.get('x-request-id')).toBe('trace-42')
    expect(((await r.json()) as { requestId: string }).requestId).toBe('trace-42')
  })

  it('replaces an unsafe incoming x-request-id', async () => {
    const r = await get(makeApp(), '/who', { 'x-request-id': 'bad id with spaces' })
    expect(r.headers.get('x-request-id')).toMatch(/^[a-z0-9]{6,20}$/)
  })

  it('sets the x-request-id header on error responses too', async () => {
    const r = await get(makeApp(), '/boom', { 'x-request-id': 'err-1' })
    expect(r.status).toBe(500)
    expect(r.headers.get('x-request-id')).toBe('err-1')
  })

  it('keeps 40 concurrent requests isolated across awaits', async () => {
    const app = makeApp()
    const rs = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        get(app, `/slow/${(i % 6) * 2}`, { 'x-request-id': `req-${i}` }),
      ),
    )
    const bodies = (await Promise.all(rs.map((r) => r.json()))) as { same: boolean; id: string }[]
    expect(bodies.every((b) => b.same)).toBe(true)
    expect(bodies.map((b) => b.id)).toEqual(Array.from({ length: 40 }, (_, i) => `req-${i}`))
  })

  it('is visible in hooks that run after the handler', async () => {
    const seen: string[] = []
    const app = new Elysia()
      .use(requestContext)
      .onAfterHandle(() => {
        seen.push(`after:${getContext()?.requestId}`)
      })
      .onError(() => {
        seen.push(`error:${getContext()?.requestId}`)
      })
      .get('/ok', () => 'ok')
      .get('/boom', () => {
        throw new Error('x')
      })
    await get(app, '/ok', { 'x-request-id': 'a1' })
    await get(app, '/boom', { 'x-request-id': 'b1' })
    expect(seen).toEqual(['after:a1', 'error:b1'])
  })

  it('works when mounted inside a nested module', async () => {
    const module = new Elysia({ prefix: '/m' })
      .use(requestContext)
      .get('/who', () => auditService.describe())
    const app = new Elysia().use(module)
    const r = await get(app, '/m/who', { 'x-request-id': 'nested' })
    expect(((await r.json()) as { requestId: string }).requestId).toBe('nested')
  })

  it('two apps in one process do not share a request', async () => {
    const [a, b] = [makeApp(), makeApp()]
    const [ra, rb] = await Promise.all([
      get(a, '/slow/6', { 'x-request-id': 'app-a' }),
      get(b, '/slow/1', { 'x-request-id': 'app-b' }),
    ])
    expect(((await ra.json()) as { id: string }).id).toBe('app-a')
    expect(((await rb.json()) as { id: string }).id).toBe('app-b')
  })
})
