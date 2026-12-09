import { Elysia, t } from 'elysia'
import { currentContext, storage, withContextEnter } from './context'

// In-process: app.handle() with prebuilt Requests. No sockets, no load generator.
const N = Number(process.env.N ?? 100_000)
const ROUNDS = Number(process.env.ROUNDS ?? 9)

const routes = (a: Elysia<any, any, any, any, any, any, any>, read: boolean) =>
  a
    .get('/hello', () => (read ? { id: currentContext().requestId.length } : { ok: true }))
    .post('/v', ({ body }) => ({ id: 1, name: body.name }), {
      body: t.Object({ name: t.String() }),
      response: t.Object({ id: t.Number(), name: t.String() }),
    })

let counter = 0
const constCtx = { requestId: 'x', user: null, tx: null, outbox: [] }
const variants = {
  plain: routes(new Elysia(), false),
  'hook-empty': routes(
    new Elysia().onRequest(() => {}),
    false,
  ),
  'als-fresh': routes(
    new Elysia().onRequest(() => {
      storage.enterWith({ requestId: 'x', user: null, tx: null, outbox: [] })
    }),
    false,
  ),
  'uuid-only': routes(
    new Elysia().onRequest(() => {
      crypto.randomUUID()
    }),
    false,
  ),
  'als-const': routes(
    new Elysia().onRequest(() => {
      storage.enterWith(constCtx)
    }),
    false,
  ),
  'als-counter': routes(
    new Elysia().onRequest(() => {
      storage.enterWith({ requestId: `r${++counter}`, user: null, tx: null, outbox: [] })
    }),
    false,
  ),
  als: routes(new Elysia().use(withContextEnter), false),
  'als+read': routes(new Elysia().use(withContextEnter), true),
}

const mk = (kind: 'get' | 'post') =>
  kind === 'get'
    ? () => new Request('http://localhost/hello')
    : () =>
        new Request('http://localhost/v', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{"name":"x"}',
        })

async function run(
  app: { handle: (r: Request) => Response | Promise<Response> },
  make: () => Request,
) {
  const t0 = performance.now()
  for (let i = 0; i < N; i++) await app.handle(make())
  return N / ((performance.now() - t0) / 1000)
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

for (const kind of ['get', 'post'] as const) {
  const make = mk(kind)
  for (const v of Object.values(variants)) await run(v, make) // warmup
  const res: Record<string, number[]> = Object.fromEntries(
    Object.keys(variants).map((k) => [k, []]),
  )
  for (let r = 0; r < ROUNDS; r++)
    for (const [name, app] of Object.entries(variants)) res[name]!.push(await run(app, make))
  // paired: ratio of each variant to plain in the same round, then the median of the ratios
  for (const [name, xs] of Object.entries(res)) {
    const ratios = xs.map((x, i) => x / res.plain![i]!)
    console.log(
      `${kind.padEnd(4)} ${name.padEnd(11)} median ${Math.round(median(xs)).toString().padStart(7)} rps  paired ${((median(ratios) - 1) * 100).toFixed(1).padStart(6)}%`,
    )
  }
}
