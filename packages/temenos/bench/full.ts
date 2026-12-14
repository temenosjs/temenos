// Plain Elysia against the full createApp() as it ships now (all defaults on), in process.
// usage: taskset -c 0 bun bench/full.ts   (VARIANT='<name>' runs plain and that one only: a fresh process per variant
// keeps one app's garbage from slowing the next)
import { Elysia, t } from 'elysia'
import { createApp, routes } from '../src'

const schema = {
  body: t.Object({ name: t.String() }),
  response: t.Object({ id: t.Number(), name: t.String() }),
}
const plain = new Elysia()
  .get('/hello/:id', ({ params }) => ({ id: params.id }))
  .post('/v', ({ body }) => ({ id: 1, name: body.name }), schema)

const options = { logger: { level: 'silent' as const }, docs: { enabled: false } }
const full = (extra: Record<string, unknown> = {}) =>
  createApp({ ...options, ...extra }).use(
    routes('', { public: true })
      .get('/hello/:id', ({ params }) => ({ id: params.id }), { public: true })
      .post('/v', ({ body }) => ({ id: 1, name: body.name }), { ...schema, public: true }),
  )
const variants: Record<string, { handle: (r: Request) => Response | Promise<Response> }> = {
  plain,
  'rateLimit off': full({ security: { rateLimit: false } }),
  '+ headers off': full({ security: { rateLimit: false, headers: false } }),
  '+ csrf off': full({ security: { rateLimit: false, headers: false, csrf: false } }),
  '+ ops off': full({
    security: { rateLimit: false, headers: false, csrf: false },
    ops: { health: false, ready: false },
  }),
  'rate limit on (max 1e9)': full({
    security: { rateLimit: { max: 1e9, per: '1h' }, headers: false, csrf: false },
  }),
  'ops + metrics': full({ security: { rateLimit: false }, ops: { metrics: true } }),
}
const only = process.env.VARIANT
if (only) for (const k of Object.keys(variants)) if (k !== only && k !== 'plain') delete variants[k]
const n = 20000
const get = () => new Request('http://localhost/hello/7')
const post = () =>
  new Request('http://localhost/v', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"name":"x"}',
  })
for (const [label, make] of [
  ['GET', get],
  ['POST', post],
] as const) {
  const out: string[] = []
  let base = 0
  for (const [name, app] of Object.entries(variants)) {
    const res = await app.handle(make())
    if (res.status >= 300) throw new Error(`${name} ${label}: ${res.status}`)
    for (let i = 0; i < 2000; i++) await app.handle(make())
    let best = 0
    for (let r = 0; r < 5; r++) {
      const s = performance.now()
      for (let i = 0; i < n; i++) {
        await app.handle(make())
        // Elysia runs onAfterResponse hooks (request logging) from setImmediate: without a turn of
        // the event loop they would never run inside the timed loop, and their cost would be missed
        if (i % 32 === 31) await new Promise((r) => setImmediate(r))
      }
      best = Math.max(best, n / ((performance.now() - s) / 1000))
    }
    const us = 1e6 / best
    if (name === 'plain') base = us
    out.push(
      `${name}=${Math.round(best / 1000)}k (${us.toFixed(2)} µs${name === 'plain' ? '' : `, +${(us - base).toFixed(2)}`})`,
    )
  }
  console.log(label, out.join('\n    '))
}
