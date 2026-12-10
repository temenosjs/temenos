// Why validationDefaults used to cost ~0.95 µs/request: a rest-spread context passed into a call.
// Elysia decides per route what to put in the context. A handler that names what it uses gets only
// that; one that rest-spreads the context AND passes it on gets everything built every request,
// cookie jar included — even on a route that never looks at a cookie.
// usage: taskset -c 0 bun spikes/profile/bisect.ts <variant>
import { Elysia } from 'elysia'

const N = 50_000
const route = (a: Elysia) => a.get('/hello/:id', ({ params }) => ({ id: params.id }))

/** Stands in for `locatePropertyError`: it only ever reads `query` and `params`. */
function locate(inputs: { query?: unknown; params?: unknown }): undefined {
  for (const value of [inputs.query, inputs.params]) if (value === undefined) return undefined
  return undefined
}

const variants: Record<string, () => Elysia> = {
  plain: () => route(new Elysia()),

  // rest-spread, never passed on: free
  'rest-unused': () =>
    route(
      new Elysia().onError({ as: 'global' }, ({ code, error, set, ...request }) => {
        void code
        void error
        void set
        void request
        return undefined
      }),
    ),

  // what Temenos did: the whole context escapes into a call — Elysia must build all of it
  'rest-passed-on': () =>
    route(
      new Elysia().onError({ as: 'global' }, ({ code, error, set, ...request }) => {
        void code
        void error
        void set
        return locate(request as never)
      }),
    ),

  // the fix: name the two properties the call actually needs
  named: () =>
    route(
      new Elysia().onError({ as: 'global' }, ({ code, error, set, query, params }) => {
        void code
        void error
        void set
        return locate({ query, params })
      }),
    ),
}

const name = process.argv[2] ?? 'plain'
const make = variants[name]
if (!make) {
  console.error(`unknown variant. One of: ${Object.keys(variants).join(', ')}`)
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
