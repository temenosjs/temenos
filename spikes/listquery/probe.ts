import { Elysia, t } from 'elysia'

const app = new Elysia().get('/raw', ({ query }) => ({ query }))

const call = async (path: string) => {
  const res = await app.handle(new Request(`http://localhost${path}`))
  return res.json()
}

console.log('bracket:', JSON.stringify(await call('/raw?filter[status]=active&filter[year]=2024')))
console.log('dotted :', JSON.stringify(await call('/raw?filter.status=active')))
console.log('repeat :', JSON.stringify(await call('/raw?tag=a&tag=b')))
console.log('sort   :', JSON.stringify(await call('/raw?sort=-createdAt')))

// with a schema that declares a nested object
const typed = new Elysia().get('/typed', ({ query }) => ({ query }), {
  query: t.Object({
    filter: t.Optional(t.Object({ status: t.Optional(t.String()) })),
    sort: t.Optional(t.String()),
  }),
})
const res = await typed.handle(
  new Request('http://localhost/typed?filter[status]=active&sort=-createdAt'),
)
console.log('typed  :', res.status, JSON.stringify(await res.json()))
