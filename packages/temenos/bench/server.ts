import { Elysia, t } from 'elysia'
import { createApp, routes } from '../src'

const schema = {
  body: t.Object({ name: t.String() }),
  response: t.Object({ id: t.Number(), name: t.String() }),
}
const app =
  process.env.MODE === 'temenos'
    ? createApp({ logger: { level: 'silent' }, docs: { enabled: false } }).use(
        routes('', { public: true })
          .get('/hello/:id', ({ params }) => ({ id: params.id }), { public: true })
          .post('/v', ({ body }) => ({ id: 1, name: body.name }), { ...schema, public: true }),
      )
    : new Elysia()
        .get('/hello/:id', ({ params }) => ({ id: params.id }))
        .post('/v', ({ body }) => ({ id: 1, name: body.name }), schema)
;(app as { listen: (p: number) => unknown }).listen(Number(process.env.PORT ?? 3112))
console.log('ready')
