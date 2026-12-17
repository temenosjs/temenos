import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { type AiError, ai, createApp, t } from 'temenos'
import { openai, strictable } from '../src'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const quiet = { logger: { level: 'silent' as const } }

/** A stand-in for the Responses API: records what the SDK sends, answers what the test says. */
const seen: { path: string; headers: Headers; body: Json }[] = []
const response = (over: Json = {}) => ({
  id: 'resp_1',
  object: 'response',
  created_at: 1,
  status: 'completed',
  model: 'gpt-6.2-astra',
  output: [
    {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'Dune.', annotations: [] }],
    },
  ],
  usage: {
    input_tokens: 100,
    input_tokens_details: { cached_tokens: 80 },
    output_tokens: 3,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 103,
  },
  ...over,
})
let answer: (body: Json) => Response = () => Response.json(response())
const sse = (events: Json[]) =>
  new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

let server: ReturnType<typeof Bun.serve>
beforeAll(() => {
  process.env.OPENAI_API_KEY = 'sk-test'
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = await request.json()
      seen.push({ path: new URL(request.url).pathname, headers: request.headers, body })
      return answer(body)
    },
  })
})
afterAll(() => server.stop(true))
afterEach(() => {
  seen.length = 0
  answer = () => Response.json(response())
})

const run = async (
  fn: () => Promise<unknown>,
  options: Parameters<typeof openai>[0] = {},
): Promise<unknown> => {
  let outcome: unknown
  const app = createApp(quiet)
    .use(openai({ baseURL: `http://localhost:${server.port}/v1`, maxRetries: 0, ...options }))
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

describe('@temenosjs/openai', () => {
  it('sends a Responses request with the key, default model and nothing stored', async () => {
    const result = (await run(() =>
      ai.generate({ prompt: 'a funny book', system: 'Pick books.', effort: 'low', maxTokens: 500 }),
    )) as Json
    expect(result.text).toBe('Dune.')
    expect(result.stop).toBe('end')
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 3, cachedInputTokens: 80 })
    const { path, headers, body } = seen[0] as Json
    expect(path).toBe('/v1/responses')
    expect(headers.get('authorization')).toBe('Bearer sk-test')
    expect(body).toEqual({
      model: 'gpt-6.2-astra',
      input: [{ role: 'user', content: 'a funny book' }],
      max_output_tokens: 500,
      store: false,
      instructions: 'Pick books.',
      reasoning: { effort: 'low' },
    })
  })

  it('asks for strict structured output when every field is required', async () => {
    answer = () =>
      Response.json(
        response({
          output: [
            {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: '{"title":"Dune"}', annotations: [] }],
            },
          ],
        }),
      )
    const result = (await run(() =>
      ai.generate({ prompt: 'one', schema: t.Object({ title: t.String() }) }),
    )) as Json
    expect(result.output).toEqual({ title: 'Dune' })
    expect(seen[0]?.body.text.format).toEqual({
      type: 'json_schema',
      name: 'answer',
      strict: true,
      schema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
        additionalProperties: false,
      },
    })
  })

  it('leaves strict off for a schema with optional fields', () => {
    expect(strictable({ type: 'object', properties: { a: {}, b: {} }, required: ['a'] })).toBe(
      false,
    )
    expect(
      strictable({
        type: 'object',
        properties: {
          a: { type: 'array', items: { type: 'object', properties: {}, required: [] } },
        },
        required: ['a'],
      }),
    ).toBe(true)
  })

  it('reports a refusal, a cut-off answer and an API error as AiError', async () => {
    answer = () =>
      Response.json(
        response({
          output: [
            {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'refusal', refusal: 'no' }],
            },
          ],
        }),
      )
    expect(((await run(() => ai.generate({ prompt: 'x' }))) as AiError).reason).toBe('refused')
    answer = () =>
      Response.json(
        response({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
      )
    expect(
      (
        (await run(() =>
          ai.generate({ prompt: 'x', schema: t.Object({ a: t.String() }) }),
        )) as AiError
      ).reason,
    ).toBe('truncated')
    answer = () =>
      Response.json({ error: { message: 'bad', type: 'invalid_request_error' } }, { status: 400 })
    expect(((await run(() => ai.generate({ prompt: 'x' }))) as AiError).reason).toBe('failed')
  })

  it('streams text deltas and ends with the usage', async () => {
    answer = () =>
      sse([
        {
          type: 'response.created',
          sequence_number: 0,
          response: response({ status: 'in_progress', output: [] }),
        },
        {
          type: 'response.output_text.delta',
          sequence_number: 1,
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          delta: 'Du',
          logprobs: [],
        },
        {
          type: 'response.output_text.delta',
          sequence_number: 2,
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          delta: 'ne.',
          logprobs: [],
        },
        { type: 'response.completed', sequence_number: 3, response: response() },
      ])
    const result = (await run(async () => {
      const s = ai.stream({ prompt: 'x', model: 'gpt-6.2-sol' })
      const pieces: string[] = []
      for await (const piece of s) pieces.push(piece)
      return { pieces, response: await s.response }
    })) as Json
    expect(result.pieces).toEqual(['Du', 'ne.'])
    expect(result.response.text).toBe('Dune.')
    expect(seen[0]?.body.stream).toBe(true)
    expect(seen[0]?.body.model).toBe('gpt-6.2-sol')
  })
})
