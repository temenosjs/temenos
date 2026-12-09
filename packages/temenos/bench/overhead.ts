// What does createApp() add to a plain Elysia app? Paired in-process loops (app.handle), alternating
// modes each round so machine drift cancels; the median of the per-round ratios is reported.
// usage: taskset -c 0 bun bench/overhead.ts [rounds] [requestsPerRound]
import { Elysia, t } from 'elysia'
import { createApp, routes } from '../src'

const rounds = Number(process.argv[2] ?? 15)
const n = Number(process.argv[3] ?? 20_000)

const schema = {
  body: t.Object({ name: t.String() }),
  response: t.Object({ id: t.Number(), name: t.String() }),
}
const plain = new Elysia()
  .get('/hello/:id', ({ params }) => ({ id: params.id }))
  .post('/v', ({ body }) => ({ id: 1, name: body.name }), schema)
const framework = createApp({ logger: { level: 'silent' }, docs: { enabled: false } }).use(
  routes('', { tag: 'Bench', public: true })
    .get('/hello/:id', ({ params }) => ({ id: params.id }), { public: true })
    .post('/v', ({ body }) => ({ id: 1, name: body.name }), { ...schema, public: true }),
)

const get = () => new Request('http://localhost/hello/7')
const post = () =>
  new Request('http://localhost/v', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"name":"x"}',
  })

async function rate(
  app: { handle: (r: Request) => Response | Promise<Response> },
  make: () => Request,
) {
  const start = performance.now()
  for (let i = 0; i < n; i++) await app.handle(make())
  return n / ((performance.now() - start) / 1000)
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number
for (const [label, make] of [
  ['GET /hello', get],
  ['POST /v (validated)', post],
] as const) {
  await rate(plain, make)
  await rate(framework, make) // warm up
  const ratios: number[] = []
  let plainRps = 0
  let frameworkRps = 0
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 === 0 ? [plain, framework] : [framework, plain]
    const result = new Map<unknown, number>()
    for (const app of order) result.set(app, await rate(app, make))
    plainRps = result.get(plain) as number
    frameworkRps = result.get(framework) as number
    ratios.push(frameworkRps / plainRps)
  }
  console.log(
    `${label}: temenos/plain median ${(median(ratios) * 100).toFixed(1)}% (last round plain ${Math.round(plainRps)} rps, temenos ${Math.round(frameworkRps)} rps)`,
  )
}
