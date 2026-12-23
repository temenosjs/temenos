// A hook that returns a promise without being `async` is awaited like a handler is: when the
// promise rejects, the request stops there with the error's own answer (ADR-197).
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createApp, routes, UnauthorizedException } from '../src'

const quiet = { logger: { level: 'silent' }, security: { rateLimit: false } } as const
type Query = { query: Record<string, string | undefined> }

const check = (ok: boolean): Promise<void> =>
  Promise.resolve().then(() => {
    if (!ok) throw new UnauthorizedException('The key is wrong')
  })
const stored = () => {
  const pending = check(false)
  pending.catch(() => {})
  return pending
}

function library() {
  const members = routes('/members', { public: true })
    .get('/transform', () => 'MEMBERS', {
      transform: ({ query }: Query) => (query.key === 'k' ? undefined : check(false)),
    })
    .get(
      '/resolve',
      (() => 'MEMBERS') as never,
      {
        resolve: ({ query }: Query) => (query.key === 'k' ? {} : check(false).then(() => ({}))),
      } as never,
    )
    .get('/before', () => 'MEMBERS', {
      beforeHandle: ({ query }: Query) => (query.key === 'k' ? undefined : check(false)),
    })
    .get('/block', () => 'MEMBERS', {
      transform: ({ query }: Query) => {
        const pending = query.key === 'k' ? undefined : stored()
        return pending
      },
    })
    .get('/several', () => 'MEMBERS', {
      beforeHandle: [
        () => {},
        ({ query }: Query) => (query.key === 'k' ? undefined : check(false)),
      ],
    })
    .get('/bound', () => 'MEMBERS', { transform: check.bind(null, false) as never })
    .get('/after', () => 'MEMBERS', {
      afterHandle: ({ query }: Query) => (query.key === 'k' ? undefined : check(false)),
    })
    .get('/parse', () => 'MEMBERS')
    .post('/parse', () => 'MEMBERS', {
      parse: ({ query }: Query) => (query.key === 'k' ? { ok: true } : check(false)),
    })
  const derived = routes('/loans', { public: true })
    .derive(({ query }: Query) => (query.key === 'k' ? {} : check(false).then(() => ({}))))
    .get('/derive', () => 'LOANS')
  const resolved = routes('/fines', { public: true })
    .resolve(({ query }: Query) => (query.key === 'k' ? {} : check(false).then(() => ({}))))
    .onBeforeHandle(({ query }: Query) => (query.late === '1' ? check(false) : undefined))
    .get('/resolve', () => 'FINES')
  return createApp(quiet).use(members).use(derived).use(resolved)
}

describe('a hook that returns a promise without being async', () => {
  let app: ReturnType<typeof library>
  let base: string
  beforeAll(() => {
    app = library()
    app.listen({ port: 0, hostname: '127.0.0.1' })
    base = `http://127.0.0.1:${app.server?.port}`
  })
  afterAll(async () => {
    await app.stop(true)
  })

  const paths = [
    '/members/transform',
    '/members/resolve',
    '/members/before',
    '/members/block',
    '/members/several',
    '/members/after',
    '/loans/derive',
    '/fines/resolve',
  ]
  for (const path of paths) {
    it(`${path}: a rejection stops the request with the standard answer`, async () => {
      for (const send of [
        (url: string) => fetch(url),
        (url: string) => app.handle(new Request(url)) as Promise<Response>,
      ]) {
        const refused = await send(`${base}${path}`)
        expect(refused.status).toBe(401)
        const body = (await refused.json()) as Record<string, unknown>
        expect(body).toMatchObject({ statusCode: 401, code: 'UNAUTHORIZED' })
        expect(typeof body.requestId).toBe('string')
        expect(refused.headers.get('x-content-type-options')).toBe('nosniff')
        const allowed = await send(`${base}${path}?key=k`)
        expect(allowed.status).toBe(200)
        expect(await allowed.text()).toBeOneOf(['MEMBERS', 'LOANS', 'FINES'])
      }
    })
  }

  it('a bound function used as a hook is awaited too', async () => {
    expect((await fetch(`${base}/members/bound`)).status).toBe(401)
  })

  it('a parse hook that rejects stops the request', async () => {
    const send = (query: string) =>
      fetch(`${base}/members/parse${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
    expect((await send('')).status).toBeGreaterThanOrEqual(400)
    expect(await (await send('')).text()).not.toContain('MEMBERS')
    expect((await send('?key=k')).status).toBe(201)
  })

  it('a hook of the module added with onBeforeHandle is awaited', async () => {
    expect((await fetch(`${base}/fines/resolve?key=k&late=1`)).status).toBe(401)
  })

  it('a hook that cannot return a promise keeps its synchronous path', () => {
    const plain = createApp(quiet).use(
      routes('/books', { public: true }).get(
        '/',
        (() => 'BOOKS') as never,
        {
          beforeHandle: ({ set }: { set: { headers: Record<string, string> } }) => {
            Object.assign(set.headers, { 'x-shelf': '1' })
          },
          transform: () => ({ shelf: 1 }),
        } as never,
      ),
    )
    const route = (
      plain as unknown as {
        router: { history: Array<{ path: string; hooks: Record<string, unknown[]> }> }
      }
    ).router.history.find((r) => r.path === '/books/')
    for (const name of ['beforeHandle', 'transform']) {
      for (const hook of route?.hooks[name] ?? [])
        expect((hook as { isAsync?: boolean }).isAsync).not.toBe(true)
    }
  })
})
