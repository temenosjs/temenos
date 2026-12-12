// How the cost over plain Elysia grows with the number of awaits inside a handler (in process).
// usage: bun bench/awaits.ts   (one variant per process: VARIANT=plain|ctx|full AWAITS=n)
import { Elysia } from 'elysia'
import { createApp, routes } from '../src'

const n = Number(process.env.AWAITS ?? 0)
const work = async () => {
  for (let i = 0; i < n; i++) await Promise.resolve(i)
  return { ok: true }
}
const app =
  process.env.VARIANT === 'full'
    ? createApp({
        logger: { level: 'silent' },
        docs: { enabled: false },
        security: { rateLimit: false },
      }).use(routes('', { public: true }).get('/x', work, { public: true }))
    : new Elysia().get('/x', work)
const req = () => new Request('http://localhost/x')
for (let i = 0; i < 3000; i++) await app.handle(req())
let best = Number.POSITIVE_INFINITY
for (let round = 0; round < 5; round++) {
  const t0 = performance.now()
  for (let i = 0; i < 20000; i++) await app.handle(req())
  best = Math.min(best, ((performance.now() - t0) * 1000) / 20000)
}
console.log(`${process.env.VARIANT ?? 'plain'} awaits=${n}: ${best.toFixed(2)} µs`)
