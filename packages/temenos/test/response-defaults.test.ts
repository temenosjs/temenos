import { describe, expect, it } from 'bun:test'
import { createApp } from '../src/app/create-app'
import { routes } from '../src/routes/routes'
import { t } from '../src/schemas/t'

const Loan = t.Object({ id: t.Number(), bookId: t.String(), dueAt: t.Date() })
const row = () => ({
  id: 1,
  bookId: 'b1',
  dueAt: new Date('2026-01-02T03:04:05Z'),
  memberPasswordHash: 'secret',
})

const app = createApp()
  .post('/loans', row, { response: Loan })
  .post('/loans/renew', ({ status }) => status(202, row() as never), { response: { 202: Loan } })
  .post('/loans/bad', ({ status }) => status(409, { code: 'ALREADY_BORROWED' }))
  .post('/loans/invalid', () => 'ok', { body: t.Object({ bookId: t.String() }) })
  .get('/loans/:id', row, { response: Loan })
  .get('/loans', () => [row(), row()], { response: t.Array(Loan) })
  .delete('/loans/:id', () => undefined)
  .delete('/fines/:id', row, { response: Loan })

const call = (path: string, method: string, init: RequestInit = {}) =>
  app.handle(new Request(`http://localhost${path}`, { method, ...init }))

describe('response defaults', () => {
  it('POST answers 201', async () => {
    expect((await call('/loans', 'POST')).status).toBe(201)
  })

  it('POST never leaks fields that are not in the response schema', async () => {
    const body = (await (await call('/loans', 'POST')).json()) as Record<string, unknown>
    expect(body).toEqual({ id: 1, bookId: 'b1', dueAt: '2026-01-02T03:04:05.000Z' })
    expect(body).not.toHaveProperty('memberPasswordHash')
  })

  it('serializes dates as ISO strings and filters fields on GET, lists included', async () => {
    expect(await (await call('/loans/1', 'GET')).json()).toEqual({
      id: 1,
      bookId: 'b1',
      dueAt: '2026-01-02T03:04:05.000Z',
    })
    const list = (await (await call('/loans', 'GET')).json()) as Record<string, unknown>[]
    expect(list).toHaveLength(2)
    expect(list.every((x) => !('memberPasswordHash' in x))).toBe(true)
  })

  it('keeps a status the handler chose', async () => {
    const renewed = await call('/loans/renew', 'POST')
    expect(renewed.status).toBe(202)
    expect(await renewed.json()).not.toHaveProperty('memberPasswordHash')
    expect((await call('/loans/bad', 'POST')).status).toBe(409)
  })

  it('does not turn a failed POST into 201', async () => {
    const r = await call('/loans/invalid', 'POST', {
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(r.status).toBe(400)
  })

  it('DELETE returning nothing answers 204 with an empty body', async () => {
    const r = await call('/loans/1', 'DELETE')
    expect(r.status).toBe(204)
    expect(await r.text()).toBe('')
  })

  it('DELETE returning a body keeps 200', async () => {
    expect((await call('/fines/1', 'DELETE')).status).toBe(200)
  })

  it('GET is unchanged', async () => {
    expect((await call('/loans/1', 'GET')).status).toBe(200)
  })

  it('a POST that chose 200 answers 200 (an explicit status always wins)', async () => {
    const a = createApp()
      .post(
        '/set',
        ({ set }) => {
          set.status = 200
          return { id: 1, bookId: 'b1', dueAt: new Date(0), memberPasswordHash: 'x' }
        },
        { response: Loan },
      )
      .post('/helper', ({ status }) => status(200, row() as never), { response: { 200: Loan } })
      .post('/named', ({ set }) => {
        set.status = 'OK'
        return 'ok'
      })
      .post('/hook', () => 'ok', {
        beforeHandle({ set }) {
          set.status = 200
        },
      })
      .post('/default', () => 'ok')
    const post = (path: string) =>
      a.handle(new Request(`http://localhost${path}`, { method: 'POST' }))
    const set = await post('/set')
    expect(set.status).toBe(200)
    expect(await set.json()).not.toHaveProperty('memberPasswordHash')
    const helper = await post('/helper')
    expect(helper.status).toBe(200)
    expect(await helper.json()).not.toHaveProperty('memberPasswordHash')
    expect((await post('/named')).status).toBe(200)
    expect((await post('/hook')).status).toBe(200)
    expect((await post('/default')).status).toBe(201)
  })

  it("Elysia's own response check (which writes 200) is not a choice", async () => {
    const Reserved = t.Object({ bookId: t.String(), memberId: t.Nullable(t.String()) })
    const a = createApp()
      .use(
        routes('/internal', { public: true }).post(
          '/reserve',
          () => ({ bookId: 'b1', memberId: null }),
          { response: Reserved },
        ),
      )
      .post('/plain', () => ({ bookId: 'b1', memberId: null }), { response: Reserved })
      .post('/after', () => ({ bookId: 'b1', memberId: null }), {
        response: { 200: Reserved },
        afterHandle() {},
      })
    for (const path of ['/internal/reserve', '/plain', '/after']) {
      const r = await a.handle(new Request(`http://localhost${path}`, { method: 'POST' }))
      expect(r.status, path).toBe(201)
    }
  })

  it('a DELETE that chose 200 keeps it even with an empty body', async () => {
    const a = createApp().delete('/x', ({ set }) => {
      set.status = 200
    })
    expect((await a.handle(new Request('http://localhost/x', { method: 'DELETE' }))).status).toBe(
      200,
    )
  })

  it('the choice does not carry over to the next request', async () => {
    let choose = true
    const a = createApp().post('/x', ({ set }) => {
      if (choose) set.status = 200
      return 'ok'
    })
    const post = () => a.handle(new Request('http://localhost/x', { method: 'POST' }))
    expect((await post()).status).toBe(200)
    choose = false
    expect((await post()).status).toBe(201)
  })
})

describe('a handler that returns a Response chose its own status', () => {
  // a mounted third-party handler (Better Auth, a webhook) must not have its status rewritten
  const app = createApp({ logger: { level: 'silent' } }).use(
    routes('/mounted', { public: true })
      .post('/ok', () => new Response('{"ok":true}', { status: 200 }))
      .post('/made', () => new Response(null, { status: 202 }))
      .delete('/gone', () => new Response('bye', { status: 200 })),
  )

  it('leaves a 200 from a POST alone instead of making it 201', async () => {
    const res = await app.handle(new Request('http://localhost/mounted/ok', { method: 'POST' }))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('{"ok":true}')
  })

  it('leaves any other status alone too', async () => {
    const res = await app.handle(new Request('http://localhost/mounted/made', { method: 'POST' }))
    expect(res.status).toBe(202)
  })

  it('does not turn a DELETE into 204 when it answered with a body', async () => {
    const res = await app.handle(new Request('http://localhost/mounted/gone', { method: 'DELETE' }))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('bye')
  })
})
