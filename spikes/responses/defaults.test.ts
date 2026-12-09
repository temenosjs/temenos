import { expect, it } from 'bun:test'
import { Elysia, t } from 'elysia'
import { responseDefaults } from './defaults'

const Row = t.Object({ id: t.Number(), name: t.String(), at: t.Date() })
const app = new Elysia()
  .use(responseDefaults)
  .post('/p', () => ({ id: 1, name: 'n', at: new Date('2026-01-02T03:04:05Z'), secret: 'x' }), {
    response: Row,
  })
  .post('/explicit', ({ status }) => status(202, { id: 1, name: 'n', at: new Date(0) }), {
    response: { 202: Row },
  })
  .post(
    '/set',
    ({ set }) => {
      set.status = 200
      return { id: 1, name: 'n', at: new Date(0) }
    },
    { response: Row },
  )
  .delete('/d', () => undefined)
  .delete('/d2', () => ({ id: 1, name: 'n', at: new Date(0) }), { response: Row })
  .get('/g', () => ({ id: 1, name: 'n', at: new Date(0) }), { response: Row })

const call = (p: string, method: string) =>
  app.handle(new Request(`http://localhost${p}`, { method }))

it('POST returns 201 and still filters fields and serializes Date', async () => {
  const r = await call('/p', 'POST')
  expect(r.status).toBe(201)
  expect(await r.json()).toEqual({ id: 1, name: 'n', at: '2026-01-02T03:04:05.000Z' })
})
it('an explicit status wins over the default', async () => {
  expect((await call('/explicit', 'POST')).status).toBe(202)
})
it('KNOWN: explicit set.status = 200 on POST is indistinguishable from the default', async () => {
  expect((await call('/set', 'POST')).status).toBe(201)
})
it('DELETE returning undefined → 204 with empty body', async () => {
  const r = await call('/d', 'DELETE')
  expect(r.status).toBe(204)
  expect(await r.text()).toBe('')
})
it('DELETE returning a body keeps 200', async () =>
  expect((await call('/d2', 'DELETE')).status).toBe(200))
it('GET unchanged', async () => expect((await call('/g', 'GET')).status).toBe(200))

it('native Elysia: extra fields are stripped by the response schema without any hook', async () => {
  const a = new Elysia().get('/f', () => ({ id: 1, name: 'n', secret: 'x', at: new Date(0) }), {
    response: Row,
  })
  expect(await (await a.handle(new Request('http://localhost/f'))).json()).toEqual({
    id: 1,
    name: 'n',
    at: '1970-01-01T00:00:00.000Z',
  })
})
it('native Elysia: t.String({ format: "date-time" }) rejects a Date object (use t.Date())', async () => {
  const a = new Elysia().get('/f', () => ({ at: new Date(0) as unknown as string }), {
    response: t.Object({ at: t.String({ format: 'date-time' }) }),
  })
  expect((await a.handle(new Request('http://localhost/f'))).status).toBe(422)
})
it('onAfterHandle setting 201 bypasses the response schema (secret leaks): why defaults use mapResponse', async () => {
  const a = new Elysia()
    .onAfterHandle({ as: 'global' }, ({ set }) => {
      set.status = 201
    })
    .post('/f', () => ({ id: 1, name: 'n', secret: 'x', at: new Date(0) }), { response: Row })
  const body = (await (
    await a.handle(new Request('http://localhost/f', { method: 'POST' }))
  ).json()) as any
  expect(body.secret).toBe('x')
})
