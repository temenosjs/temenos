import { Elysia } from 'elysia'

const ROUNDS = 5
const N = 20_000

async function measure(
  name: string,
  app: { handle: (r: Request) => Response | Promise<Response> },
) {
  const req = () => new Request('http://localhost/x')
  for (let i = 0; i < 2000; i++) await app.handle(req()) // warm the AOT
  let best = 0
  for (let r = 0; r < ROUNDS; r++) {
    const start = Bun.nanoseconds()
    for (let i = 0; i < N; i++) await app.handle(req())
    const perOp = (Bun.nanoseconds() - start) / N / 1000 // µs
    const rps = 1_000_000 / perOp
    best = Math.max(best, rps)
  }
  console.log(
    `${name.padEnd(38)} ${(best / 1000).toFixed(0).padStart(5)}k rps   ${(1_000_000 / best).toFixed(2)} µs/req`,
  )
  return 1_000_000 / best
}

const noop = () => {}

const plain = new Elysia().get('/x', () => 'ok')
const globalTransform = new Elysia().onTransform({ as: 'global' }, noop).get('/x', () => 'ok')
const routeTransform = new Elysia().get('/x', () => 'ok', { transform: noop })
// a global hook on an app whose route does not need it
const globalUnused = new Elysia()
  .onTransform({ as: 'global' }, noop)
  .get('/x', () => 'ok')
  .get('/y', () => 'ok')
const globalDerive = new Elysia()
  .derive({ as: 'global' }, () => ({ u: null }))
  .get('/x', () => 'ok')
const routeDerive = new Elysia().get('/x', () => 'ok', { transform: () => {} })
const globalAsyncDerive = new Elysia()
  .derive({ as: 'global' }, async () => ({ u: null }))
  .get('/x', () => 'ok')

const base = await measure('plain elysia', plain)
const a = await measure('+ global onTransform (no-op)', globalTransform)
const b = await measure('+ route-level transform (no-op)', routeTransform)
const c = await measure('+ global onTransform, 2 routes', globalUnused)
const d = await measure('+ global derive (sync)', globalDerive)
const e = await measure('+ route transform instead of derive', routeDerive)
const f = await measure('+ global derive (async)', globalAsyncDerive)

console.log('\ncost over plain, µs/request:')
for (const [name, v] of [
  ['global onTransform', a],
  ['route transform', b],
  ['global onTransform (2 routes)', c],
  ['global derive sync', d],
  ['route transform', e],
  ['global derive ASYNC', f],
] as const)
  console.log(`  ${name.padEnd(32)} ${(v - base).toFixed(2)}`)
