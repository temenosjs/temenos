import { AsyncLocalStorage } from 'node:async_hooks'
import { Elysia } from 'elysia'

const N = 20_000
async function measure(
  name: string,
  app: { handle: (r: Request) => Response | Promise<Response> },
) {
  const req = () => new Request('http://localhost/x')
  for (let i = 0; i < 2000; i++) await app.handle(req())
  let best = 0
  for (let r = 0; r < 5; r++) {
    const start = Bun.nanoseconds()
    for (let i = 0; i < N; i++) await app.handle(req())
    best = Math.max(best, N / ((Bun.nanoseconds() - start) / 1e9))
  }
  const us = 1_000_000 / best
  console.log(`${name.padEnd(44)} ${us.toFixed(2)} µs/req`)
  return us
}

const storage = new AsyncLocalStorage<object>()
const plain = new Elysia().get('/x', () => 'ok')

// what the request context layer actually does: wrap the whole request in ALS
const withALS = new Elysia()
  .onRequest(() => {
    storage.enterWith({ requestId: Math.random().toString(36).slice(2), user: null })
  })
  .get('/x', () => 'ok')

// what request logging does: two hooks, one building a JSON line
const withLogging = new Elysia()
  .onRequest(() => {})
  .onAfterResponse({ as: 'global' }, (ctx) => {
    const c = ctx as unknown as { request: Request; path: string }
    JSON.stringify({
      level: 'info',
      time: new Date().toISOString(),
      msg: 'request',
      method: c.request.method,
      path: c.path,
      status: 200,
      durationMs: 1.2,
    })
  })
  .get('/x', () => 'ok')

// what the validation hook does: look the route up, then walk the schema
const routes = Array.from({ length: 40 }, (_, i) => ({ method: 'GET', path: `/r${i}`, hooks: {} }))
const withLookup = new Elysia()
  .onTransform({ as: 'global' }, (ctx) => {
    const c = ctx as unknown as { request: Request; route: string }
    routes.find((r) => r.method === c.request.method && r.path === c.route)
  })
  .get('/x', () => 'ok')

const base = await measure('plain elysia', plain)
const als = await measure('+ AsyncLocalStorage.enterWith per request', withALS)
const log = await measure('+ request logging (2 hooks, JSON line)', withLogging)
const look = await measure('+ uncached route lookup in a hook', withLookup)

console.log('\ncost over plain, µs/request:')
console.log('  AsyncLocalStorage   ', (als - base).toFixed(2))
console.log('  request logging     ', (log - base).toFixed(2))
console.log('  route lookup        ', (look - base).toFixed(2))
