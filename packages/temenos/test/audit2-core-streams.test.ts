// An error inside a stream handler is recorded like every other error of a request (the app's
// logger and the error tracker, with the request id), not printed as it is by the server.
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { createApp, definePlugin, ErrorTracker, NotFoundException, routes } from '../src'

const captured: Array<{ error: Error; requestId?: string | undefined }> = []
const tracker = definePlugin({
  name: 'test-tracker',
  provides: ErrorTracker,
  setup: ({ provide }) =>
    provide(ErrorTracker, {
      capture: (error, info) =>
        void captured.push({
          error: error as Error,
          requestId: (info as { requestId?: string }).requestId,
        }),
    }),
})()

const closed: string[] = []

function library() {
  return createApp({ logger: { level: 'silent' }, security: { rateLimit: false } })
    .use(tracker)
    .use(
      routes('/loans', { public: true })
        .get('/sync', function* () {
          yield 'first '
          throw new Error('the sync list broke')
        })
        .get('/async', async function* () {
          yield 'first '
          await Bun.sleep(5)
          throw new Error('the async list broke')
        })
        .get('/early', async function* () {
          if (closed.length >= 0) throw new NotFoundException('No such list')
          yield 'never'
        })
        .get('/whole', async function* () {
          yield 'one '
          yield 'two '
          yield 'three'
        })
        .get('/long', async function* () {
          try {
            for (let i = 0; i < 1000; i++) {
              yield `row ${i}\n`
              await Bun.sleep(5)
            }
          } finally {
            closed.push('long')
          }
        }),
    )
}

describe('a stream handler', () => {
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

  for (const kind of ['sync', 'async']) {
    it(`${kind}: an error after the first value is recorded, and the stream ends`, async () => {
      captured.length = 0
      const warn = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const answer = await fetch(`${base}/loans/${kind}`, {
          headers: { 'x-request-id': `desk-${kind}` },
        })
        expect(answer.status).toBe(200)
        expect(await answer.text()).toBe('first ')
        for (let i = 0; i < 20 && captured.length === 0; i++) await Bun.sleep(10)
        expect(captured.map((c) => c.error.message)).toEqual([`the ${kind} list broke`])
        expect(captured[0]?.requestId).toBe(`desk-${kind}`)
        expect(warn).not.toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    })
  }

  it('an error before the first value is answered by the error handler', async () => {
    const answer = await fetch(`${base}/loans/early`)
    expect(answer.status).toBe(404)
    expect(await answer.json()).toMatchObject({ code: 'NOT_FOUND', message: 'No such list' })
  })

  it('a stream without an error arrives whole', async () => {
    expect(await (await fetch(`${base}/loans/whole`)).text()).toBe('one two three')
  })

  it('a client that leaves ends the handler: its finally block runs', async () => {
    const abort = new AbortController()
    const answer = await fetch(`${base}/loans/long`, { signal: abort.signal })
    const reader = answer.body?.getReader()
    await reader?.read()
    abort.abort()
    for (let i = 0; i < 100 && closed.length === 0; i++) await Bun.sleep(10)
    expect(closed).toEqual(['long'])
  })
})
