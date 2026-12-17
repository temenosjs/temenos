import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { type AiError, ai, createApp, t } from 'temenos'
import { anthropic } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const quiet = { logger: { level: 'silent' as const } }

/** A stand-in for the Messages API: records what the SDK sends, answers what the test says. */
const seen: { headers: Headers; body: Json }[] = []
let answer: (body: Json) => Response
const message = (over: Json = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [{ type: 'text', text: 'Dune.' }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: {
    input_tokens: 10,
    output_tokens: 3,
    cache_read_input_tokens: 90,
    cache_creation_input_tokens: 0,
  },
  ...over,
})
const sse = (events: Json[]) =>
  new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

let server: ReturnType<typeof Bun.serve>
beforeAll(() => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = await request.json()
      seen.push({ headers: request.headers, body })
      return answer(body)
    },
  })
})
afterAll(() => server.stop(true))
afterEach(() => {
  seen.length = 0
  answer = () => Response.json(message())
})
answer = () => Response.json(message())

const run = async (
  fn: () => Promise<unknown>,
  options: Parameters<typeof anthropic>[0] = {},
): Promise<unknown> => {
  let outcome: unknown
  const app = createApp(quiet)
    .use(anthropic({ baseURL: `http://localhost:${server.port}`, maxRetries: 0, ...options }))
    .get('/run', async () => {
      try {
        outcome = await fn()
      } catch (error) {
        outcome = error
      }
      return 'ok'
    })
  await app.handle(new Request('http://localhost/run'))
  return outcome
}

describe('@temenosjs/anthropic', () => {
  it('sends a Messages request with the key, default model, cached system and fallbacks', async () => {
    const result = (await run(() =>
      ai.generate({ prompt: 'a funny book', system: 'Pick books.', effort: 'low', maxTokens: 500 }),
    )) as Json
    expect(result.text).toBe('Dune.')
    expect(result.stop).toBe('end')
    expect(result.model).toBe('claude-opus-5-5')
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 3, cachedInputTokens: 90 })
    const { headers, body } = seen[0] as Json
    // this SDK sends the key as a bearer token; older ones used x-api-key
    expect(headers.get('authorization') ?? `Bearer ${headers.get('x-api-key')}`).toBe(
      'Bearer sk-ant-test',
    )
    expect(headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01')
    expect(body.model).toBe('claude-opus-5-5')
    expect(body.max_tokens).toBe(500)
    expect(body.messages).toEqual([{ role: 'user', content: 'a funny book' }])
    expect(body.system).toEqual([
      { type: 'text', text: 'Pick books.', cache_control: { type: 'ephemeral' } },
    ])
    expect(body.output_config).toEqual({ effort: 'low' })
    expect(body.fallbacks).toBe('default')
    expect(body.thinking).toBeUndefined()
  })

  it('asks for structured output with a schema and returns the checked value', async () => {
    answer = () => Response.json(message({ content: [{ type: 'text', text: '{"title":"Dune"}' }] }))
    const result = (await run(() =>
      ai.generate({ prompt: 'one book', schema: t.Object({ title: t.String() }) }),
    )) as Json
    expect(result.output).toEqual({ title: 'Dune' })
    expect(seen[0]?.body.output_config.format).toEqual({
      type: 'json_schema',
      schema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
        additionalProperties: false,
      },
    })
  })

  it('takes the text after a switch to a fallback model', async () => {
    answer = () =>
      Response.json(
        message({
          model: 'claude-opus-4-8',
          content: [
            { type: 'text', text: 'partial' },
            {
              type: 'fallback',
              from: { model: 'claude-opus-5-5' },
              to: { model: 'claude-opus-4-8' },
            },
            { type: 'text', text: 'Answer.' },
          ],
        }),
      )
    const result = (await run(() => ai.generate({ prompt: 'x' }))) as Json
    expect(result.text).toBe('Answer.')
    expect(result.model).toBe('claude-opus-4-8')
  })

  it('turns a refusal into AiError refused, and an API error into AiError failed', async () => {
    answer = () => Response.json(message({ content: [], stop_reason: 'refusal' }))
    expect(((await run(() => ai.generate({ prompt: 'x' }))) as AiError).reason).toBe('refused')
    answer = () =>
      Response.json(
        { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } },
        { status: 400 },
      )
    expect(((await run(() => ai.generate({ prompt: 'x' }))) as AiError).reason).toBe('failed')
  })

  it('can leave out fallbacks and caching, and use another model', async () => {
    await run(() => ai.generate({ prompt: 'x', system: 's' }), {
      fallbacks: false,
      cacheSystem: false,
      model: 'claude-sonnet-5-5',
    })
    const { headers, body } = seen[0] as Json
    expect(body.model).toBe('claude-sonnet-5-5')
    expect(body.fallbacks).toBeUndefined()
    expect(headers.get('anthropic-beta')).toBeNull()
    expect(body.system).toEqual([{ type: 'text', text: 's' }])
  })

  it('streams text deltas and ends with the usage', async () => {
    answer = () =>
      sse([
        { type: 'message_start', message: message({ content: [], stop_reason: null }) },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Du' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ne.' } },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 4 },
        },
        { type: 'message_stop' },
      ])
    const result = (await run(async () => {
      const s = ai.stream({ prompt: 'x' })
      const pieces: string[] = []
      for await (const piece of s) pieces.push(piece)
      return { pieces, response: await s.response }
    })) as Json
    expect(result.pieces).toEqual(['Du', 'ne.'])
    expect(result.response.text).toBe('Dune.')
    expect(result.response.usage.outputTokens).toBe(4)
    expect(seen[0]?.body.stream).toBe(true)
  })
})
