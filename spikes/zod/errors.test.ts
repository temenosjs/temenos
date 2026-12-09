import { expect, it } from 'bun:test'
import { Elysia, t } from 'elysia'
import * as z from 'zod'

/** Candidate normalizer used by the global error handler (VALIDATION_FAILED.fields). */
function fieldsOf(error: any): { path: string; message: string }[] {
  const all = error.all as any[] | undefined
  return (all ?? []).map((e) => ({
    // TypeBox: e.path is "/a/b" ; Zod (Standard Schema): e.path is ["a","b"]
    path: Array.isArray(e.path)
      ? e.path.join('.')
      : String(e.path ?? '')
          .replace(/^\//, '')
          .replaceAll('/', '.'),
    message: String(e.message),
  }))
}

const app = new Elysia()
  .onError(({ code, error }) => {
    if (code === 'VALIDATION') return { code: 'VALIDATION_FAILED', fields: fieldsOf(error) }
  })
  .post('/tb', ({ body }) => body, { body: t.Object({ a: t.Object({ b: t.Number() }) }) })
  .post('/zod', ({ body }) => body, { body: z.object({ a: z.object({ b: z.number() }) }) })

const post = (p: string, body: unknown) =>
  app.handle(
    new Request(`http://localhost${p}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

it('TypeBox and Zod failures normalize to the same fields shape', async () => {
  const a = (await (await post('/tb', { a: { b: 'x' } })).json()) as any
  const b = (await (await post('/zod', { a: { b: 'x' } })).json()) as any
  console.log('typebox', JSON.stringify(a))
  console.log('zod', JSON.stringify(b))
  expect(a.code).toBe('VALIDATION_FAILED')
  expect(b.code).toBe('VALIDATION_FAILED')
  expect(a.fields[0].path).toBe('a.b')
  expect(b.fields[0].path).toBe('a.b')
})
