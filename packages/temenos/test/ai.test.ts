import { beforeEach, describe, expect, it } from 'bun:test'
import { Ai, AiError, ai, createApp, definePlugin, routes, t } from '../src'
import { toJsonSchema } from '../src/ai'
import { TemenosConfigError } from '../src/errors/config-error'
import { type FakeAi, fakeAi, resetMetrics } from '../src/testing'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies
type Json = any
const quiet = { logger: { level: 'silent' as const } }

const Picks = t.Object({
  picks: t.Array(t.Object({ bookId: t.String(), reason: t.String({ minLength: 1 }) })),
})

const withModel = (model: FakeAi) =>
  definePlugin({
    name: 'test-ai',
    temenos: '^1',
    provides: Ai,
    setup: ({ provide }) => provide(Ai, model),
  })()

const build = (model?: FakeAi) => {
  const app = createApp({ ...quiet, ops: { metrics: true }, security: { rateLimit: false } })
  if (model) app.use(withModel(model))
  return app.use(
    routes('/t', { public: true })
      .post(
        '/text',
        async ({ body }) => {
          const r = await ai.generate({ prompt: body.prompt, system: 'Be brief.', effort: 'low' })
          return { text: r.output, stop: r.stop, usage: r.usage, model: r.model }
        },
        { body: t.Object({ prompt: t.String() }) },
      )
      .post('/picks', async () => {
        const { output } = await ai.generate({ prompt: 'something funny', schema: Picks })
        // typed from the schema
        const first: string | undefined = output.picks[0]?.bookId
        return { first, count: output.picks.length }
      })
      .post('/catch', async () => {
        try {
          await ai.generate({ prompt: 'x', schema: Picks })
          return { reason: null }
        } catch (error) {
          return { reason: error instanceof AiError ? error.reason : String(error) }
        }
      })
      .post('/stream', async () => {
        const s = ai.stream({ prompt: 'tell me' })
        const pieces: string[] = []
        for await (const piece of s) pieces.push(piece)
        return { pieces, usage: (await s.response).usage }
      })
      .post('/sse', async function* () {
        yield* ai.stream({ prompt: 'tell me' })
      })
      .post('/config', async () => {
        try {
          await ai.generate({ prompt: 'a', messages: [{ role: 'user', content: 'b' }] })
        } catch (error) {
          return { error: error instanceof TemenosConfigError ? error.message : String(error) }
        }
      }),
  )
}

const post = async (app: ReturnType<typeof build>, path: string, body: object = {}) => {
  const response = await app.handle(
    new Request(`http://localhost/t${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  return { status: response.status, body: (await response.json().catch(() => null)) as Json }
}

beforeEach(() => resetMetrics())

describe('ai.generate', () => {
  it('sends the prompt, system and effort with the default model and returns text and usage', async () => {
    const model = fakeAi('Dune, for its desert.')
    const { status, body } = await post(build(model), '/text', { prompt: 'a long one' })
    expect(status).toBe(201)
    expect(body.text).toBe('Dune, for its desert.')
    expect(body.stop).toBe('end')
    expect(body.model).toBe('fake-model')
    expect(body.usage.outputTokens).toBeGreaterThan(0)
    const call = model.calls[0]
    expect(call?.messages).toEqual([{ role: 'user', content: 'a long one' }])
    expect(call?.system).toBe('Be brief.')
    expect(call?.effort).toBe('low')
    expect(call?.maxTokens).toBe(4096)
    expect(call?.signal).toBeInstanceOf(AbortSignal)
  })

  it('returns checked, typed JSON with a schema, and sends the provider a plain JSON Schema', async () => {
    const model = fakeAi({ picks: [{ bookId: 'b1', reason: 'funny' }] })
    const { body } = await post(build(model), '/picks')
    expect(body).toEqual({ first: 'b1', count: 1 })
    const schema = model.calls[0]?.schema
    expect(schema?.name).toBe('answer')
    expect(schema?.schema).toEqual({
      type: 'object',
      properties: {
        picks: {
          type: 'array',
          items: {
            type: 'object',
            properties: { bookId: { type: 'string' }, reason: { type: 'string', minLength: 1 } },
            required: ['bookId', 'reason'],
            additionalProperties: false,
          },
        },
      },
      required: ['picks'],
      additionalProperties: false,
    })
  })

  it('answers 503 AI_UNAVAILABLE without the model text when the answer does not match', async () => {
    const model = fakeAi({ picks: [{ bookId: 'the-model-text', reason: '' }] })
    const { status, body } = await post(build(model), '/picks')
    expect(status).toBe(503)
    expect(body.code).toBe('AI_UNAVAILABLE')
    expect(JSON.stringify(body)).not.toContain('the-model-text')
  })

  it('says why in AiError.reason: refused, truncated, invalid_output, failed', async () => {
    const model = fakeAi('not json')
    const app = build(model)
    expect((await post(app, '/catch')).body.reason).toBe('invalid_output')
    model.next({ stop: 'refusal', text: '' })
    expect((await post(app, '/catch')).body.reason).toBe('refused')
    model.next({ stop: 'length', text: '{"picks":[' })
    expect((await post(app, '/catch')).body.reason).toBe('truncated')
    model.next(new Error('connection reset'))
    expect((await post(app, '/catch')).body.reason).toBe('failed')
  })

  it('times out with reason timeout', async () => {
    const slow = fakeAi(
      (request) =>
        new Promise((_resolve, reject) =>
          request.signal.addEventListener('abort', () => reject(request.signal.reason)),
        ),
    )
    const app = createApp(quiet)
      .use(withModel(slow))
      .use(
        routes('/t', { public: true }).post('/slow', async () => {
          try {
            await ai.generate({ prompt: 'x', timeout: '50ms' })
          } catch (error) {
            return { reason: (error as AiError).reason }
          }
        }),
      )
    const response = await app.handle(new Request('http://localhost/t/slow', { method: 'POST' }))
    expect(await response.json()).toEqual({ reason: 'timeout' })
  })

  it('refuses unclear input and a missing provider with a message saying what to do', async () => {
    const { body } = await post(build(fakeAi()), '/config')
    expect(body.error).toContain('either prompt')
    const none = await post(build(), '/text', { prompt: 'x' })
    expect(none.status).toBe(500)
  })

  it('counts calls and tokens on /metrics', async () => {
    const app = build(fakeAi('12345678'))
    await post(app, '/text', { prompt: 'abcd' })
    const metrics = await (await app.handle(new Request('http://localhost/metrics'))).text()
    expect(metrics).toContain(
      'temenos_ai_requests_total{provider="fake",model="fake-model",outcome="ok"} 1',
    )
    expect(metrics).toContain(
      'temenos_ai_tokens_total{provider="fake",model="fake-model",type="output"} 2',
    )
    expect(metrics).toContain(
      'temenos_ai_request_duration_seconds_count{provider="fake",model="fake-model"} 1',
    )
  })
})

describe('ai.stream', () => {
  it('yields pieces as they come and resolves the whole answer', async () => {
    const { body } = await post(build(fakeAi('one two three')), '/stream')
    expect(body.pieces.join('')).toBe('one two three')
    expect(body.pieces.length).toBe(3)
    expect(body.usage.outputTokens).toBeGreaterThan(0)
  })

  it('can be the body of a streaming route', async () => {
    const response = await build(fakeAi('one two')).handle(
      new Request('http://localhost/t/sse', { method: 'POST' }),
    )
    expect(response.status).toBe(201)
    expect(await response.text()).toContain('two')
  })

  it('works with a provider that cannot stream', async () => {
    const model = fakeAi('whole answer')
    const plain = { name: model.name, defaultModel: model.defaultModel, generate: model.generate }
    const app = createApp(quiet)
      .use(
        definePlugin({
          name: 'plain-ai',
          temenos: '^1',
          provides: Ai,
          setup: ({ provide }) => provide(Ai, plain),
        })(),
      )
      .use(
        routes('/t', { public: true }).post('/s', async () => {
          const pieces: string[] = []
          for await (const p of ai.stream({ prompt: 'x' })) pieces.push(p)
          return pieces
        }),
      )
    const response = await app.handle(new Request('http://localhost/t/s', { method: 'POST' }))
    expect(await response.json()).toEqual(['whole answer'])
  })
})

describe('toJsonSchema', () => {
  it("drops temenos' own keywords, keeps unions and literals, and closes objects", () => {
    const schema = toJsonSchema(
      t.Object({
        name: t.String({ secret: true, description: 'shown' } as never),
        kind: t.Union([t.Literal('book'), t.Literal('film')]),
        note: t.Optional(t.String()),
      }),
    )
    expect(schema).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string', description: 'shown' },
        kind: {
          anyOf: [
            { const: 'book', type: 'string' },
            { const: 'film', type: 'string' },
          ],
        },
        note: { type: 'string' },
      },
      required: ['name', 'kind'],
      additionalProperties: false,
    })
  })
})
