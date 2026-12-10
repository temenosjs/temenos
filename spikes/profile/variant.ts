// One variant per process, so JIT and GC state from an earlier variant cannot skew the next.
// usage: taskset -c 0 bun spikes/profile/variant.ts <name>
import { AsyncLocalStorage } from 'node:async_hooks'
import { Elysia } from 'elysia'
// the real framework modules, to check the reimplementations above against them
import { resolveUser } from '../../packages/temenos/src/elysia/auth'
import { requestContext } from '../../packages/temenos/src/elysia/context'
import { errorHandler } from '../../packages/temenos/src/elysia/errors'
import { requestLogging } from '../../packages/temenos/src/elysia/logging'
import { responseDefaults } from '../../packages/temenos/src/elysia/response'
import { requestTimeout } from '../../packages/temenos/src/elysia/timeout'
import { validationDefaults } from '../../packages/temenos/src/elysia/validation'
import { createLogger } from '../../packages/temenos/src/logger/logger'

const N = 50_000
const storage = new AsyncLocalStorage<{ requestId: string }>()
const starts = new WeakMap<Request, number>()
const timeouts = new WeakMap<Request, () => void>()
const flat = new Map<string, [string, object][]>()
const byMethod = new Map<string, Map<string, unknown>>([['GET', new Map()]])
const silent = { info: (_m: string, _f?: object) => {} }
const LEVEL_OFF = true
const parts: string[] = []

function pathOf(url: string): string {
  const start = url.indexOf('/', url.indexOf('//') + 2)
  if (start === -1) return '/'
  let end = url.length
  for (const mark of ['?', '#']) {
    const at = url.indexOf(mark, start)
    if (at !== -1 && at < end) end = at
  }
  return url.slice(start, end)
}

const route = (a: Elysia) => a.get('/hello/:id', ({ params }) => ({ id: params.id }))
type Ctx = { request: Request; route?: string; set: { status?: number } }

const variants: Record<string, () => Elysia> = {
  plain: () => route(new Elysia()),

  'log:now': () => route(new Elysia().onRequest(() => void performance.now())),

  'log:weakmap': () =>
    route(
      new Elysia().onRequest(({ request }) => {
        starts.set(request, performance.now())
      }),
    ),

  'log:closure': () =>
    route(
      new Elysia().onRequest(({ request }) => {
        const started = performance.now()
        starts.set(request, started)
        const requestId = storage.getStore()?.requestId
        timeouts.set(request, () => silent.info('request', { requestId, started }))
      }),
    ),

  // what Temenos does today: the fields object is built before the logger can drop the line
  'log:eager': () =>
    route(
      new Elysia()
        .onRequest(({ request }) => {
          const started = performance.now()
          starts.set(request, started)
          const requestId = storage.getStore()?.requestId
          timeouts.set(request, () => silent.info('request', { requestId, started }))
        })
        .onAfterResponse({ as: 'global' }, (c) => {
          const x = c as unknown as Ctx
          const started = starts.get(x.request)
          silent.info('request', {
            method: x.request.method,
            path: pathOf(x.request.url),
            ...(x.route && { route: x.route }),
            status: Number(x.set.status ?? 200),
            ...(started !== undefined && {
              durationMs: Math.round((performance.now() - started) * 100) / 100,
            }),
          })
        }),
    ),

  // proposed: ask the logger whether the line would be written, before doing any of the work
  'log:guarded': () =>
    route(
      new Elysia()
        .onRequest(({ request }) => {
          if (LEVEL_OFF) return
          starts.set(request, performance.now())
        })
        .onAfterResponse({ as: 'global' }, (c) => {
          if (LEVEL_OFF) return
          const x = c as unknown as Ctx
          silent.info('request', { method: x.request.method, path: pathOf(x.request.url) })
        }),
    ),

  'val:key': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (c) => {
        const x = c as unknown as { request: Request; route: string }
        flat.get(`${x.request.method} ${x.route}`)
      }),
    ),

  'val:key+onerror': () =>
    route(
      new Elysia()
        .onTransform({ as: 'global' }, (c) => {
          const x = c as unknown as { request: Request; route: string }
          flat.get(`${x.request.method} ${x.route}`)
        })
        .onError({ as: 'global' }, () => undefined),
    ),

  'val:twolevel': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (c) => {
        const x = c as unknown as { request: Request; route: string }
        byMethod.get(x.request.method)?.get(x.route)
      }),
    ),

  // controls: what an empty hook of each kind costs on its own
  'ctl:onRequest': () => route(new Elysia().onRequest(() => {})),
  'ctl:onAfterResponse': () => route(new Elysia().onAfterResponse({ as: 'global' }, () => {})),
  'ctl:both': () =>
    route(new Elysia().onRequest(() => {}).onAfterResponse({ as: 'global' }, () => {})),

  // the real thing
  'real:validation': () => route(validationDefaults(new Elysia()) as Elysia),
  'real:timeout': () => route(new Elysia().use(requestTimeout)) as Elysia,
  'real:response': () => route(new Elysia().use(responseDefaults)) as Elysia,
  'real:auth': () => route(resolveUser(new Elysia()) as Elysia),
  'real:errors': () => route(new Elysia().use(errorHandler)) as Elysia,
  'real:context': () => route(new Elysia().use(requestContext)) as Elysia,
  'real:logging': () => {
    const a = new Elysia()
    requestLogging(
      a,
      createLogger({ level: 'silent', redact: [], flaggedKeys: () => new Set<string>() }),
    )
    return route(a)
  },
  'real:ctx+logging': () => {
    const a = new Elysia().use(requestContext)
    requestLogging(
      a,
      createLogger({ level: 'silent', redact: [], flaggedKeys: () => new Set<string>() }),
    )
    return route(a as Elysia)
  },

  // does touching a context property make Elysia materialize it? (its AOT reads the hook source)
  'val:touch-query': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (c) => {
        const x = c as unknown as { query: unknown }
        if (x.query === undefined) return
      }),
    ),
  'val:touch-body': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (c) => {
        const x = c as unknown as { body: unknown }
        if (x.body === undefined) return
      }),
    ),
  'val:touch-all': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (c) => {
        const x = c as unknown as Record<string, unknown>
        // biome-ignore lint/correctness/noSelfAssign: reproduces the real hook's write-back
        for (const part of ['body', 'query', 'params']) if (x[part] !== undefined) x[part] = x[part]
      }),
    ),

  // validationDefaults' onError is `({ code, error, set, ...request }) => ...`
  // a rest destructure may force Elysia to build the whole context on every request
  'err:plain-cb': () => route(new Elysia().onError({ as: 'global' }, () => undefined)),
  'err:destructured': () => route(new Elysia().onError({ as: 'global' }, ({ code }) => void code)),
  'err:rest-spread': () =>
    route(
      new Elysia().onError({ as: 'global' }, ({ code, error, set, ...request }) => {
        void code
        void error
        void set
        void request
      }),
    ),

  // Elysia decides what to build per request by scanning the hook's SOURCE TEXT for property use.
  // A hook that hides its accesses behind an alias makes it build everything, cookies included.
  'infer:opaque': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (ctx) => {
        const c = ctx as unknown as { route: string; request: Request; query: unknown }
        flat.get(`${c.request.method} ${c.route}`)
      }),
    ),
  'infer:explicit': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, ({ request, route: r }) => {
        flat.get(`${request.method} ${r}`)
      }),
    ),
  'infer:touch-cookie': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (ctx) => {
        void ctx.cookie
      }),
    ),

  // the real onError shape: rest spread AND a property read on the rest variable
  'err:rest-used': () =>
    route(
      new Elysia().onError({ as: 'global' }, ({ code, error, set, ...request }) => {
        void code
        void error
        void set
        const sent = (request as { request?: Request }).request?.headers.get('content-type')
        void sent
      }),
    ),

  // the real hook assigns through a COMPUTED key: c[part] = ...
  'infer:computed-read': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (ctx) => {
        const c = ctx as unknown as Record<string, unknown>
        for (const part of parts) if (c[part] !== undefined) void c[part]
      }),
    ),
  'infer:computed-write': () =>
    route(
      new Elysia().onTransform({ as: 'global' }, (ctx) => {
        const c = ctx as unknown as Record<string, unknown>
        // biome-ignore lint/correctness/noSelfAssign: reproduces the real hook's write-back
        for (const part of parts) if (c[part] !== undefined) c[part] = c[part]
      }),
    ),

  'ctx:enterWith': () =>
    route(
      new Elysia().onRequest(() => {
        storage.enterWith({ requestId: Math.random().toString(36).slice(2, 9) })
      }),
    ),

  'ctx:enterWith+header': () =>
    route(
      new Elysia().onRequest(({ set }) => {
        const id = Math.random().toString(36).slice(2, 9)
        storage.enterWith({ requestId: id })
        set.headers['x-request-id'] = id
      }),
    ),
}

const name = process.argv[2] ?? 'plain'
const make = variants[name]
if (!make) {
  console.error(`unknown variant '${name}'. One of: ${Object.keys(variants).join(', ')}`)
  process.exit(1)
}
const app = make()
const req = () => new Request('http://localhost/hello/7')
for (let i = 0; i < 10_000; i++) await app.handle(req())
let best = 0
for (let r = 0; r < 5; r++) {
  const s = Bun.nanoseconds()
  for (let i = 0; i < N; i++) await app.handle(req())
  best = Math.max(best, N / ((Bun.nanoseconds() - s) / 1e9))
}
console.log((1_000_000 / best).toFixed(3))
