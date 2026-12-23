import { afterAll, describe, expect, it } from 'bun:test'
import { type HttpError, http } from '../src'

interface Seen {
  method: string
  path: string
  headers: Record<string, string>
  body: string
}

describe('http: a redirect', () => {
  const seenByOther: Seen[] = []
  const seenByFirst: Seen[] = []
  const note = async (list: Seen[], request: Request) => {
    list.push({
      method: request.method,
      path: new URL(request.url).pathname,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    })
  }
  const other = Bun.serve({
    port: 0,
    fetch: async (request) => {
      await note(seenByOther, request)
      return Response.json({ from: 'other' })
    },
  })
  const first = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      await note(seenByFirst, request)
      const to = (status: number, location: string) =>
        new Response(null, { status, headers: { location } })
      if (url.pathname === '/moved') return to(302, `http://localhost:${other.port}/landing`)
      if (url.pathname === '/moved-307') return to(307, `http://localhost:${other.port}/landing`)
      if (url.pathname === '/same') return to(307, '/here?page=2')
      if (url.pathname === '/see-other') return to(303, '/here')
      if (url.pathname === '/loop') return to(302, '/loop')
      return Response.json({ from: 'first' })
    },
  })
  afterAll(async () => {
    await first.stop(true)
    await other.stop(true)
  })
  const base = () => `http://127.0.0.1:${first.port}`
  const credentials = {
    authorization: 'Bearer provider-key',
    cookie: 'sid=1',
    'x-api-key': 'provider-key-2',
    'x-fines-account': 'library-7',
    accept: 'application/json',
  }

  it('to another origin goes without the headers the caller set for the first one', async () => {
    seenByOther.length = 0
    const answer = await http.get(`${base()}/moved`, { headers: credentials })
    expect(answer.json()).toEqual({ from: 'other' })
    expect(answer.url).toBe(`http://localhost:${other.port}/landing`)
    const [got] = seenByOther
    expect(got?.headers.accept).toBe('application/json')
    for (const name of ['authorization', 'cookie', 'x-api-key', 'x-fines-account', 'x-request-id'])
      expect(got?.headers[name]).toBeUndefined()
  })

  it('to another origin never takes the body along: the call fails and says what to do', async () => {
    seenByOther.length = 0
    const error = (await http
      .post(`${base()}/moved-307`, { headers: credentials, json: { card: 'member-card' } })
      .catch((e: unknown) => e)) as HttpError
    expect(error).toBeInstanceOf(Error)
    expect(String((error.cause as Error).message)).toContain('another origin')
    expect(seenByOther).toHaveLength(0)
  })

  it('a POST answered 302 to another origin continues as a GET, without body or credentials', async () => {
    seenByOther.length = 0
    const answer = await http.post(`${base()}/moved`, {
      headers: credentials,
      json: { card: 'member-card' },
    })
    expect(answer.status).toBe(200)
    expect(seenByOther[0]).toMatchObject({ method: 'GET', body: '' })
    expect(seenByOther[0]?.headers['x-api-key']).toBeUndefined()
    expect(seenByOther[0]?.headers['content-type']).toBeUndefined()
  })

  it('on the same origin is followed as before, with headers and body', async () => {
    seenByFirst.length = 0
    const answer = await http.post(`${base()}/same`, {
      headers: credentials,
      json: { title: 'Dune' },
    })
    expect(answer.json()).toEqual({ from: 'first' })
    expect(answer.url).toBe(`${base()}/here`)
    const landed = seenByFirst.at(-1)
    expect(landed).toMatchObject({ method: 'POST', path: '/here', body: '{"title":"Dune"}' })
    expect(landed?.headers['x-api-key']).toBe('provider-key-2')
    expect(landed?.headers.authorization).toBe('Bearer provider-key')
    seenByFirst.length = 0
    await http.post(`${base()}/see-other`, { json: { title: 'Dune' } })
    expect(seenByFirst.at(-1)).toMatchObject({ method: 'GET', path: '/here', body: '' })
  })

  it('that never ends is given up on', async () => {
    const error = (await http
      .get(`${base()}/loop`, { retry: false })
      .catch((e: unknown) => e)) as HttpError
    expect(String((error.cause as Error).message)).toContain('redirected more than 5 times')
  })
})
