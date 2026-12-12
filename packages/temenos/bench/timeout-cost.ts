// Cost of the request-timeout layer with C requests in flight, each waiting on a real timer tick.
// usage: taskset -c 0 bun bench/timeout-cost.ts [concurrency]
import { createApp, routes } from '../src'

const C = Number(process.argv[2] ?? 32)
const app = createApp({
  docs: { enabled: false },
  logger: { level: 'silent' },
  security: { rateLimit: false },
}).use(
  routes('', { public: true }).get(
    '/x',
    async () => {
      await new Promise((r) => setImmediate(r))
      return { ok: true }
    },
    { public: true },
  ),
)
const one = () => app.handle(new Request('http://localhost/x'))
const batch = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.all(Array.from({ length: C }, one))
}
await batch(100)
let best = Number.POSITIVE_INFINITY
for (let r = 0; r < 7; r++) {
  const t0 = performance.now()
  await batch(300)
  best = Math.min(best, ((performance.now() - t0) * 1000) / (300 * C))
}
console.log(`C=${C}: ${best.toFixed(2)} µs/request`)
