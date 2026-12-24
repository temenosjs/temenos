// `x-timeout-ms` is how one service tells another how long its caller still waits (ADR-123). Only a
// call with a valid service token may set a request's deadline; from anyone else it is ignored, and
// the proxies never pass a visitor's own header on.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createApp, routes } from '../src'
import { apiProxy } from '../src/frontend'
import { forwarder } from '../src/services'
import { signServiceToken } from '../src/services/token'

const SECRET = 'a-secret-of-thirty-two-characters!!'
const quiet = { logger: { level: 'silent' }, security: { rateLimit: false } } as const
const saved = { SERVICE_SECRET: process.env.SERVICE_SECRET, CATALOG_URL: process.env.CATALOG_URL }

const catalog = createApp({ ...quiet, service: { name: 'catalog' } }).use(
  routes('/books', { public: true })
    .get('/slow', async () => {
      await Bun.sleep(150)
      return 'BOOKS'
    })
    .get('/budget', ({ request }) => ({ budget: request.headers.get('x-timeout-ms') })),
)
const forward = forwarder('catalog')
const gateway = createApp({ ...quiet, service: { name: 'gateway' } }).use(
  routes('/catalog', { public: true }).all('/*', ({ request, params }) =>
    forward(request, `/${(params as Record<string, string>)['*']}`),
  ),
)

let catalogUrl = ''
let gatewayUrl = ''
beforeAll(() => {
  process.env.SERVICE_SECRET = SECRET
  catalog.listen({ port: 0, hostname: '127.0.0.1' })
  catalogUrl = `http://127.0.0.1:${catalog.server?.port}`
  process.env.CATALOG_URL = catalogUrl
  gateway.listen({ port: 0, hostname: '127.0.0.1' })
  gatewayUrl = `http://127.0.0.1:${gateway.server?.port}`
})
afterAll(async () => {
  await catalog.stop(true)
  await gateway.stop(true)
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

const token = () =>
  signServiceToken({ from: 'lending', to: 'catalog', user: null }, Buffer.from(SECRET))

describe('x-timeout-ms', () => {
  it('from a visitor is ignored', async () => {
    const answer = await fetch(`${catalogUrl}/books/slow`, { headers: { 'x-timeout-ms': '20' } })
    expect(answer.status).toBe(200)
    expect(await answer.text()).toBe('BOOKS')
  })

  it('from another service of the system is the deadline of the request', async () => {
    const started = Date.now()
    const answer = await fetch(`${catalogUrl}/books/slow`, {
      headers: { 'x-timeout-ms': '20', 'x-service-token': token() },
    })
    expect(answer.status).toBe(408)
    expect(Date.now() - started).toBeLessThan(140)
    const inTime = await fetch(`${catalogUrl}/books/slow`, {
      headers: { 'x-timeout-ms': '5000', 'x-service-token': token() },
    })
    expect(inTime.status).toBe(200)
  })

  it('with a token that does not pass is refused, not timed', async () => {
    const answer = await fetch(`${catalogUrl}/books/slow`, {
      headers: { 'x-timeout-ms': '20', 'x-service-token': `${token()}x` },
    })
    expect(answer.status).toBe(401)
  })

  it('a forwarder sends its own time left, not what the visitor wrote', async () => {
    const answer = await fetch(`${gatewayUrl}/catalog/books/budget`, {
      headers: { 'x-timeout-ms': '7' },
    })
    expect(answer.status).toBe(200)
    const { budget } = (await answer.json()) as { budget: string }
    expect(Number(budget)).toBeGreaterThan(20_000)
  })

  it("apiProxy() does not pass a visitor's header on", async () => {
    const proxy = apiProxy({ url: catalogUrl })
    const answer = await proxy(
      new Request('https://library.example/api/books/budget', {
        headers: { 'x-timeout-ms': '7' },
      }),
    )
    expect(answer.status).toBe(200)
    expect(await answer.json()).toEqual({ budget: null })
  })
})
