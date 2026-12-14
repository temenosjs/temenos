// One Temenos layer stack, served over a real socket, for bench/wrk.sh.
// usage: LAYER=<name> PORT=3113 taskset -c 0 bun bench/layer-server.ts
import { Elysia, t } from 'elysia'
import { createApp, routes } from '../src'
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
const stack =
  (...fns: ((a: Elysia) => Elysia)[]) =>
  () =>
    add(fns.reduce((a, f) => f(a), new Elysia()))

/** The full app as a user gets it, through createApp() and routes(). */
const full = () =>
  createApp({
    logger: { level: (process.env.LOG_LEVEL ?? 'silent') as 'silent' },
    docs: { enabled: false },
    // the default 300 a minute would answer 429 within a second of load
    security: { rateLimit: { max: 1e9, per: '1h' } },
  }).use(
    routes('', { public: true })
      .get('/hello/:id', ({ params }) => ({ id: params.id }), { public: true })
      .post('/v', ({ body }) => ({ id: 1, name: body.name }), { ...schema, public: true }),
  )

const layers: Record<string, () => { listen: (p: number) => unknown }> = {
  plain: stack() as never,
  ctx: stack(ctx) as never,
  'ctx+tmo': stack(ctx, tmo) as never,
  'ctx+tmo+rsp': stack(ctx, tmo, rsp) as never,
  '+val': stack(ctx, tmo, rsp, val) as never,
  '+usr': stack(ctx, tmo, rsp, val, usr) as never,
  '+err': stack(ctx, tmo, rsp, val, usr, err) as never,
  '+log': stack(ctx, tmo, rsp, val, usr, err, log) as never,
  full: full as never,
}

const name = process.env.LAYER ?? 'plain'
const make = layers[name]
if (!make) {
  console.error(`unknown LAYER '${name}'. One of: ${Object.keys(layers).join(', ')}`)
  process.exit(1)
}
make().listen(Number(process.env.PORT ?? 3113))
console.log('ready')
