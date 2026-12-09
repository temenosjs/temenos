import { expect, it } from 'bun:test'
import { app } from './zod'

const call = (p: string, init?: RequestInit) =>
  app.handle(new Request(`http://localhost${p}`, init))
const post = (p: string, body: unknown) =>
  call(p, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

it('body: valid input passes and defaults apply', async () => {
  const r = await post('/loans', { bookId: 'bk_1', memberPhone: '99' })
  console.log('POST /loans', r.status, await r.text())
})
it('body: invalid input → 422 with error shape', async () => {
  const r = await post('/loans', { bookId: 'x', days: 99 })
  console.log('invalid body', r.status, (await r.text()).slice(0, 600))
  expect(r.status).toBe(422)
})
it('query coercion + defaults', async () => {
  const r = await call('/loans?page=3')
  console.log('query', r.status, await r.text())
  const d = await call('/loans')
  console.log('query default', d.status, await d.text())
})
it('params coercion', async () => {
  const r = await call('/loans/42')
  console.log('params', r.status, await r.text())
})
it('mixed typebox body + zod response', async () => {
  const r = await post('/mixed', { n: 5 })
  console.log('mixed', r.status, await r.text())
})
it('OpenAPI: request body, query params and the date response are all documented', async () => {
  const doc = (await (await call('/openapi/json')).json()) as any
  const post = doc.paths['/loans'].post
  const bodyJson = JSON.stringify(post.requestBody.content['application/json'].schema)
  // .meta() survives: description, example, title, custom flag
  expect(bodyJson).toContain('"description":"Book to borrow"')
  expect(bodyJson).toContain('"example":"bk_123"')
  expect(bodyJson).toContain('"title":"Loan input"')
  expect(bodyJson).toContain('"pii":true')
  // response with z.date() is present and the date is an ISO string
  const resp = JSON.stringify(post.responses)
  console.log('responses:', resp)
  expect(post.responses['200']).toBeDefined()
  expect(resp).toContain('"format":"date-time"')
  // query params
  const params = doc.paths['/loans'].get.parameters
  expect(params.map((p: any) => p.name)).toEqual(['page', 'q'])
  console.log('page param:', JSON.stringify(params[0]))
})
