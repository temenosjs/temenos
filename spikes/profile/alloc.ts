// Allocations per request: heap used before and after N requests, with a forced GC either side.
// usage: taskset -c 0 bun spikes/profile/alloc.ts <variant>
import { Elysia } from 'elysia'
import { requestContext } from '../../packages/temenos/src/elysia/context'
import { requestLogging } from '../../packages/temenos/src/elysia/logging'
import { validationDefaults } from '../../packages/temenos/src/elysia/validation'
import { createLogger } from '../../packages/temenos/src/logger/logger'

const N = Number(process.env.N ?? 50_000)
const route = (a: Elysia) => a.get('/hello/:id', ({ params }) => ({ id: params.id }))
const silentLogger = () =>
  createLogger({ level: 'silent', redact: [], flaggedKeys: () => new Set<string>() })

const apps: Record<string, () => Elysia> = {
  plain: () => route(new Elysia()),
  context: () => route(new Elysia().use(requestContext)) as Elysia,
  validation: () => route(validationDefaults(new Elysia()) as Elysia),
  logging: () => {
    const a = new Elysia()
    requestLogging(a, silentLogger())
    return route(a)
  },
  full: () => {
    const a = validationDefaults(new Elysia().use(requestContext) as Elysia) as Elysia
    requestLogging(a, silentLogger())
    return route(a)
  },
}

const name = process.argv[2] ?? 'plain'
const app = apps[name]?.()
if (!app) {
  console.error(`unknown variant '${name}'. One of: ${Object.keys(apps).join(', ')}`)
  process.exit(1)
}
const req = () => new Request('http://localhost/hello/7')
for (let i = 0; i < 10_000; i++) await app.handle(req())

Bun.gc(true)
await Bun.sleep(50)
Bun.gc(true)
const before = process.memoryUsage()
for (let i = 0; i < N; i++) await app.handle(req())
const after = process.memoryUsage()
// WeakMap entries can need more than one cycle to go; settle properly before calling it retention
for (let i = 0; i < 5; i++) {
  Bun.gc(true)
  await Bun.sleep(100)
}
const settled = process.memoryUsage()

const kb = (n: number) => (n / 1024).toFixed(0)
console.log(
  `${name.padEnd(12)} heapUsed +${kb(after.heapUsed - before.heapUsed).padStart(8)} KB over ${N} requests` +
    `  = ${((after.heapUsed - before.heapUsed) / N).toFixed(0).padStart(5)} B/request` +
    `   retained after GC: ${kb(settled.heapUsed - before.heapUsed)} KB`,
)
