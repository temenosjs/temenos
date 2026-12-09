import { expect, it } from 'bun:test'
import { openapi } from '@elysiajs/openapi'
import { Elysia, t } from 'elysia'
import { flaggedPaths, Member } from './keywords'

const sample = {
  id: 1,
  name: 'A',
  phone: '9999999999',
  nested: { card: '4111', tags: ['x'] },
  either: 'e',
}

const app = new Elysia()
  .use(openapi())
  .post('/m', ({ body }) => body, { body: Member, response: Member })
const call = (p: string, init?: RequestInit) =>
  app.handle(new Request(`http://localhost${p}`, init))

it('flags are kept on the schema object', () => {
  expect((Member.properties.name as any).pii).toBe(true)
  expect((Member.properties.nested.properties.card as any).encrypt).toBe(true)
})

it('validation ignores the custom keywords (valid passes, invalid still fails)', async () => {
  const ok = await call('/m', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(sample),
  })
  expect(ok.status).toBe(200)
  const bad = await call('/m', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...sample, phone: 'short' }),
  })
  expect(bad.status).toBe(422)
})

it('flags are visible in the route hook schemas at runtime (what the logger will read)', () => {
  const route = (app as any).routes.find((r: any) => r.path === '/m' && r.method === 'POST')
  const body = route.hooks.body ?? route.hooks.standaloneValidator?.[0]?.body
  const schema = (body?.schema ?? body) as Record<string, unknown>
  console.log('route body schema keys:', Object.keys(schema ?? {}))
  expect(flaggedPaths(schema, 'pii').sort()).toEqual(
    ['.either', '.maybe', '.name', '.nested.card', '.nested.tags[]', '.phone'].sort(),
  )
  expect(flaggedPaths(schema, 'encrypt')).toEqual(['.nested.card'])
})

it('OpenAPI output keeps the flags', async () => {
  const doc = (await (await call('/openapi/json')).json()) as any
  const s = JSON.stringify(doc)
  console.log(
    'pii in openapi:',
    s.includes('"pii":true'),
    'encrypt in openapi:',
    s.includes('"encrypt":true'),
  )
  expect(s).toContain('"pii":true')
  expect(s).toContain('"encrypt":true')
})

it('t.Transform / t.Date wrappers keep options on the inner type', () => {
  const s = t.Object({ born: t.Date({ pii: true }) })
  expect((s.properties.born as any).pii).toBe(true)
})

it('flags survive Pick / Omit / Partial / Composite (how resource() derives schemas)', () => {
  const picked = t.Pick(Member, ['name', 'phone'])
  const omitted = t.Omit(Member, ['id'])
  const partial = t.Partial(Member)
  const composite = t.Composite([
    t.Pick(Member, ['name']),
    t.Object({ extra: t.String({ pii: true }) }),
  ])
  expect(flaggedPaths(picked as any, 'pii').sort()).toEqual(['.name', '.phone'])
  expect(flaggedPaths(omitted as any, 'pii')).toContain('.name')
  expect(flaggedPaths(partial as any, 'pii')).toContain('.phone')
  expect(flaggedPaths(composite as any, 'pii').sort()).toEqual(['.extra', '.name'])
})

it('a typo-proof flag helper keeps Eden/static types unchanged', () => {
  const s = t.String({ pii: true })
  const x: string = null as unknown as typeof s.static
  void x
})
