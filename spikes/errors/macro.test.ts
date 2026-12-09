import { expect, it } from 'bun:test'
import { openapi } from '@elysiajs/openapi'
import { Elysia, t } from 'elysia'
import { app } from './macro'

const E = <const C extends string>(code: C) =>
  t.Object({
    statusCode: t.Number(),
    error: t.String(),
    message: t.String(),
    code: t.Literal(code),
  })

class Conflict extends Error {
  code = 'ALREADY_BORROWED'
}

const root = new Elysia()
  .use(openapi())
  .use(app)
  .error({ Conflict })
  .onError({ as: 'global' }, ({ error, set }) => {
    if (error instanceof Conflict) {
      set.status = 409
      return { statusCode: 409, error: 'Conflict', message: 'm', code: error.code }
    }
  })
  .macro({ fail: { response: { 409: E('ALREADY_BORROWED') } } })
  .post(
    '/throws',
    () => {
      throw new Conflict()
    },
    { fail: true, response: t.Object({ id: t.Number() }) },
  )

const get = (p: string, init?: RequestInit) =>
  root.handle(new Request(`http://localhost${p}`, init))

it('macro-injected error statuses appear in OpenAPI next to the 200', async () => {
  const doc = (await (await get('/openapi/json')).json()) as any
  const op = doc.paths['/b']?.post ?? doc.paths['/b/']?.post
  expect(Object.keys(op.responses).sort()).toEqual(expect.arrayContaining(['200', '404', '409']))
  const codes = JSON.stringify(op.responses['409'])
  expect(codes).toContain('ALREADY_BORROWED')
  expect(codes).toContain('OVERDUE_LOANS')
})

it('throwing a declared error keeps its status with macro-injected response schemas', async () => {
  const r = await get('/throws', { method: 'POST' })
  expect(r.status).toBe(409)
  expect(((await r.json()) as any).code).toBe('ALREADY_BORROWED')
})
