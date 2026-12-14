// Adds one Temenos layer at a time to a plain Elysia app to see where the time goes.
// usage: taskset -c 0 bun bench/layers.ts
import { Elysia, t } from 'elysia'
import { resolveUser } from '../src/elysia/auth'
import { requestContext } from '../src/elysia/context'
import { errorHandler } from '../src/elysia/errors'
import { requestLogging } from '../src/elysia/logging'
import { responseDefaults } from '../src/elysia/response'
import { requestTimeout } from '../src/elysia/timeout'
import { validationDefaults } from '../src/elysia/validation'
import { createLogger } from '../src/logger/logger'

const schema = {
  body: t.Object({ name: t.String() }),
  response: t.Object({ id: t.Number(), name: t.String() }),
}
const add = (app: Elysia) =>
  app
    .get('/hello/:id', ({ params }) => ({ id: params.id }))
    .post('/v', ({ body }) => ({ id: 1, name: body.name }), schema)
const logger = () => createLogger({ level: 'silent', redact: [], flaggedKeys: new Map() as never })
const stack =
  (...fns: ((a: Elysia) => Elysia)[]) =>
  () =>
    add(fns.reduce((a, f) => f(a), new Elysia()))
const ctx = (a: Elysia) => a.use(requestContext)
const tmo = (a: Elysia) => a.use(requestTimeout)
const rsp = (a: Elysia) => a.use(responseDefaults)
const val = (a: Elysia) => validationDefaults(a) as Elysia
const usr = (a: Elysia) => resolveUser(a) as Elysia
const err = (a: Elysia) => a.use(errorHandler)
const log = (a: Elysia) => {
  requestLogging(a, logger())
  return a
}
const variants: Record<string, () => { handle: (r: Request) => Response | Promise<Response> }> = {
  plain: stack(),
  c: stack(ctx),
  'c+t': stack(ctx, tmo),
  'c+t+r': stack(ctx, tmo, rsp),
  '+val': stack(ctx, tmo, rsp, val),
  '+usr': stack(ctx, tmo, rsp, val, usr),
  '+err': stack(ctx, tmo, rsp, val, usr, err),
  '+log': stack(ctx, tmo, rsp, val, usr, err, log),
}
const n = 20000
const get = () => new Request('http://localhost/hello/7')
const post = () =>
  new Request('http://localhost/v', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"name":"x"}',
  })
const apps = Object.fromEntries(Object.entries(variants).map(([k, f]) => [k, f()]))
for (const [label, make] of [
  ['GET', get],
  ['POST', post],
] as const) {
  const out: string[] = []
  for (const [name, app] of Object.entries(apps)) {
    for (let i = 0; i < 2000; i++) await app.handle(make())
    const best: number[] = []
    for (let r = 0; r < 5; r++) {
      const s = performance.now()
      for (let i = 0; i < n; i++) {
        await app.handle(make())
        // Elysia runs onAfterResponse hooks (request logging) from setImmediate: without a turn of
        // the event loop they would never run inside the timed loop, and their cost would be missed
        if (i % 32 === 31) await new Promise((r) => setImmediate(r))
      }
      best.push(n / ((performance.now() - s) / 1000))
    }
    out.push(`${name}=${Math.round(Math.max(...best) / 1000)}k`)
  }
  console.log(label, out.join('  '))
}
