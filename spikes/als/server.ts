import { Elysia, t } from 'elysia'
import { currentContext, storage, withContextEnter } from './context'

const mode = process.env.MODE ?? 'plain'
let app = new Elysia()
let counter = 0
if (mode === 'als' || mode === 'als-read') app = app.use(withContextEnter) as unknown as typeof app
if (mode === 'als-counter')
  app = app.onRequest(() => {
    storage.enterWith({ requestId: `r${++counter}`, user: null, tx: null, outbox: [] })
  }) as unknown as typeof app
const reads = mode === 'als-read'
export const server = app
  .get('/hello', () => (reads ? { id: currentContext().requestId.length } : { ok: true }))
  .post('/v', ({ body }) => ({ id: 1, name: body.name }), {
    body: t.Object({ name: t.String() }),
    response: t.Object({ id: t.Number(), name: t.String() }),
  })
  .listen(Number(process.env.PORT ?? 3111))
console.log('ready')
