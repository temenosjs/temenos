// Per-request cost of the framework itself, in process (no network, no database): each scenario
// sends N requests through app.handle() and prints µs per request. Run each scenario in its own
// process, pinned to one core, with logs into a pipe:
//   taskset -c 0 bun bench.ts <scenario> | cat
// Over a port: PORT=3200 (then wrk). Scenarios: hello, query, post, auth, notfound, invalid, list, health, all
import { jwt, sign } from '@temenosjs/jwt'
import { createApp, currentUser, routes, t } from 'temenos'
import { listQuery } from 'temenos/schemas'

const Book = t.Object({ id: t.Integer(), title: t.String(), author: t.String(), year: t.Integer() })

const secret = 'bench-secret-bench-secret-bench-secret-01'
const N = Number(process.env.N ?? 50_000)
const scenario = process.argv[2] ?? 'all'

const books = routes('/books')
  .get('/:id', ({ params }) => ({ id: params.id, title: 'Dune' }), {
    params: t.Object({ id: t.Numeric() }),
    public: true,
  })
  .get('/', ({ query }) => ({ items: [], author: query.author ?? null }), {
    query: t.Object({ author: t.Optional(t.String()), page: t.Optional(t.Numeric()) }),
    public: true,
  })
  .post('/', ({ body }) => ({ id: 1, ...body }), {
    body: t.Object({ title: t.String({ minLength: 1 }), copies: t.Integer({ minimum: 1 }) }),
    public: true,
  })
const list = routes('/list').get(
  '/',
  ({ query }) => ({ data: [], page: query.page, limit: query.limit }),
  {
    query: listQuery(Book, {
      filter: ['author', 'year'],
      sort: ['title', 'year'],
      search: ['title'],
    }),
    public: true,
  },
)
const live = routes('/live').ws('/socket', {
  body: t.Object({ type: t.String(), bookId: t.Optional(t.Number()), t: t.Optional(t.Number()) }),
  messageLimit: false,
  public: true,
  message(_ws, body) {
    return { pong: body.t ?? 0 }
  },
})
const me = routes('/me').get('/', () => ({ id: currentUser()?.id }))

const app = createApp({
  logger: { level: (process.env.LOG_LEVEL as 'info') ?? 'info' },
  // the default rate limit (300 a minute per address) would answer 429 to a benchmark
  ...(process.env.RATE_LIMIT !== '1' && { security: { rateLimit: false as const } }),
})
  .use(jwt({ secret }))
  .use(books)
  .use(me)
  .use(list)
  .use(live)

const token = await sign({ sub: 'member-1', role: 'member' }, { secret, expiresIn: '1h' })
const base = 'http://localhost'
const make: Record<string, () => Request> = {
  hello: () => new Request(`${base}/books/42`),
  query: () => new Request(`${base}/books?author=Herbert&page=2`),
  post: () =>
    new Request(`${base}/books`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"title":"Dune","copies":3}',
    }),
  auth: () => new Request(`${base}/me`, { headers: { authorization: `Bearer ${token}` } }),
  notfound: () => new Request(`${base}/nope`),
  invalid: () =>
    new Request(`${base}/books`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"title":"","copies":0}',
    }),
  list: () => new Request(`${base}/list?page=2&filter[author]=Herbert&sort=-title`),
  health: () => new Request(`${base}/health`),
}

async function run(name: string): Promise<number> {
  const build = make[name]
  if (!build) throw new Error(`unknown scenario ${name}`)
  const first = await app.handle(build())
  if (first.status >= 500 || (name !== 'notfound' && name !== 'invalid' && first.status >= 400))
    throw new Error(`${name}: ${first.status} ${await first.text()}`)
  await first.text()
  for (let i = 0; i < 5_000; i++) await (await app.handle(build())).arrayBuffer()
  const started = performance.now()
  for (let i = 0; i < N; i++) await (await app.handle(build())).arrayBuffer()
  return ((performance.now() - started) * 1000) / N
}

if (process.env.PORT) {
  // over a real port instead: `PORT=3200 bun bench.ts | cat >/dev/null`, then load it with wrk
  app.listen(Number(process.env.PORT))
  console.error(`listening on ${process.env.PORT}`)
} else {
  const names = scenario === 'all' ? Object.keys(make) : [scenario]
  for (const name of names) console.error(`${name.padEnd(10)} ${(await run(name)).toFixed(2)} µs`)
  process.exit(0)
}
