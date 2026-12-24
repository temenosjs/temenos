import { describe, expect, it } from 'bun:test'
import { Ai, AiError, type AiProvider, ai, createApp, definePlugin, routes, t } from '../src'

const quiet = { logger: { level: 'silent' as const }, security: { rateLimit: false as const } }
const usage = { inputTokens: 1, outputTokens: 1 }

const appWith = (provider: AiProvider, handler: () => unknown) =>
  createApp(quiet)
    .use(
      definePlugin({
        name: 'audit2-ai',
        temenos: '^1',
        provides: Ai,
        setup: ({ provide }) => provide(Ai, provider),
      })(),
    )
    .use(routes('/picks', { public: true }).post('/', handler as never))
const post = (app: { handle: (r: Request) => Response | Promise<Response> }) =>
  app.handle(new Request('http://localhost/picks', { method: 'POST' }))

describe('ai.generate() with a schema', () => {
  const Picks = t.Object({
    picks: t.Array(t.Object({ bookId: t.String(), reason: t.String() })),
    note: t.Optional(t.String()),
  })
  const answering = (answer: string): AiProvider => ({
    name: 'fake',
    defaultModel: 'json-1',
    generate: async () => ({ text: answer, model: 'json-1', stop: 'end', usage }),
  })

  it('gives only what the schema declares: properties added to the answer are dropped', async () => {
    let output: unknown
    const app = appWith(
      answering(
        '{"picks":[{"bookId":"b1","reason":"r","isAdmin":true}],"role":"admin","__proto__":{"polluted":1}}',
      ),
      async () => {
        output = (await ai.generate({ prompt: 'pick', schema: Picks })).output
        return { ok: true }
      },
    )
    expect((await post(app)).status).toBe(201)
    expect(output).toEqual({ picks: [{ bookId: 'b1', reason: 'r' }] })
    expect(Object.keys(output as object)).toEqual(['picks'])
    expect(Object.keys((output as { picks: object[] }).picks[0] as object)).toEqual([
      'bookId',
      'reason',
    ])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('still refuses an answer that does not match', async () => {
    let caught: unknown
    const app = appWith(answering('{"picks":[{"bookId":7}]}'), async () => {
      caught = await ai.generate({ prompt: 'pick', schema: Picks }).catch((e: unknown) => e)
      return { ok: true }
    })
    await post(app)
    expect(caught).toBeInstanceOf(AiError)
    expect((caught as AiError).reason).toBe('invalid_output')
  })
})

describe('ai.stream()', () => {
  it('ends a call whose answer grows far past what maxTokens allows', async () => {
    let sent = 0
    let stopped = false
    const endless: AiProvider = {
      name: 'fake',
      defaultModel: 'text-1',
      generate: async () => ({ text: '', model: 'text-1', stop: 'end', usage }),
      async *stream(request) {
        request.signal?.addEventListener('abort', () => {
          stopped = true
        })
        const piece = 'x'.repeat(64 * 1024)
        while (!request.signal?.aborted && sent < 100_000_000) {
          sent += piece.length
          yield { type: 'text' as const, text: piece }
        }
      },
    }
    let received = 0
    let caught: unknown
    const app = appWith(endless, async () => {
      try {
        for await (const text of ai.stream({ prompt: 'summarise', maxTokens: 100 })) {
          received += text.length
        }
      } catch (error) {
        caught = error
      }
      return { ok: true }
    })
    await post(app)
    expect(caught).toBeInstanceOf(AiError)
    expect((caught as AiError).reason).toBe('failed')
    expect(stopped).toBe(true)
    expect(received).toBeLessThanOrEqual(1_000_000)
    expect(sent).toBeLessThan(2_000_000)
  })

  it('an ordinary long answer passes', async () => {
    const provider: AiProvider = {
      name: 'fake',
      defaultModel: 'text-1',
      generate: async () => ({ text: '', model: 'text-1', stop: 'end', usage }),
      async *stream() {
        for (let i = 0; i < 100; i++) yield { type: 'text' as const, text: 'word '.repeat(200) }
        yield {
          type: 'done' as const,
          response: { text: '', model: 'text-1', stop: 'end' as const, usage },
        }
      },
    }
    let received = 0
    const app = appWith(provider, async () => {
      for await (const text of ai.stream({ prompt: 'summarise' })) received += text.length
      return { ok: true }
    })
    expect((await post(app)).status).toBe(201)
    expect(received).toBe(100_000)
  })
})
