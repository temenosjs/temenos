import OpenAI from 'openai'
import {
  Ai,
  type AiRequest,
  type AiResponse,
  type AiStop,
  type AiStreamEvent,
  definePlugin,
  t,
} from 'temenos'

type Params = OpenAI.Responses.ResponseCreateParamsNonStreaming
type Response = OpenAI.Responses.Response

/**
 * Strict mode (the answer always fits the schema) needs every property required at every level.
 * A schema with optional fields is sent without it; temenos checks the answer either way.
 */
export function strictable(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(strictable)
  if (!node || typeof node !== 'object') return true
  const schema = node as Record<string, unknown>
  if (schema.type === 'object') {
    const keys = Object.keys((schema.properties as object | undefined) ?? {})
    const required = (schema.required as string[] | undefined) ?? []
    if (!keys.every((k) => required.includes(k))) return false
  }
  return Object.values(schema).every(strictable)
}

const stopOf = (response: Response): AiStop => {
  const refused = response.output.some(
    (item) => item.type === 'message' && item.content.some((c) => c.type === 'refusal'),
  )
  if (refused) return 'refusal'
  if (response.status === 'completed') return 'end'
  const reason = response.incomplete_details?.reason
  if (reason === 'max_output_tokens') return 'length'
  if (reason === 'content_filter') return 'refusal'
  return 'other'
}

/** The answer's text, from the output items (`output_text` is only set on non-streamed responses). */
const textOf = (response: Response): string =>
  response.output
    .flatMap((item) => (item.type === 'message' ? item.content : []))
    .map((c) => (c.type === 'output_text' ? c.text : ''))
    .join('')

export function responseOf(response: Response): AiResponse {
  const usage = response.usage
  const cached = usage?.input_tokens_details?.cached_tokens ?? 0
  return {
    text: textOf(response),
    model: response.model,
    stop: stopOf(response),
    usage: {
      inputTokens: usage?.input_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      ...(cached > 0 && { cachedInputTokens: cached }),
    },
  }
}

/** The Responses API request for one `ai.*` call. Exported for tests. */
export function paramsOf(request: AiRequest): Params {
  return {
    model: request.model,
    input: request.messages.map((m) => ({ role: m.role, content: m.content })),
    max_output_tokens: request.maxTokens,
    // nothing is kept on OpenAI's side: every call carries its own conversation
    store: false,
    ...(request.system !== undefined && { instructions: request.system }),
    ...(request.effort && { reasoning: { effort: request.effort } }),
    ...(request.schema && {
      text: {
        format: {
          type: 'json_schema' as const,
          name: request.schema.name,
          schema: request.schema.schema,
          strict: strictable(request.schema.schema),
        },
      },
    }),
  }
}

/**
 * Answers `ai.generate()` and `ai.stream()` with OpenAI's Responses API, through the official
 * OpenAI SDK. The key is read from `OPENAI_API_KEY`. The SDK retries rate limits, server errors
 * and dropped connections itself (`maxRetries`, default 2). Nothing is stored on OpenAI's side
 * (`store: false`).
 *
 * - `model`: the default model (`gpt-6.2-astra`); a call can name another.
 * - A `schema` call uses structured outputs (`text.format` with `json_schema`), in strict mode
 *   when every field is required; `effort` becomes `reasoning.effort` (reasoning models only).
 * - `baseURL` points it at another server that speaks the Responses API.
 *
 * @example
 * // src/app.ts
 * import { openai } from '@temenosjs/openai'
 *
 * export const app = createApp().use(openai()).use(suggestionModule)
 */
export const openai = definePlugin({
  name: 'openai',
  temenos: '^1',
  provides: Ai,
  options: t.Object({
    model: t.Optional(t.String({ minLength: 1 })),
    maxRetries: t.Optional(t.Integer({ minimum: 0, maximum: 10 })),
    baseURL: t.Optional(t.String({ minLength: 1 })),
    organization: t.Optional(t.String({ minLength: 1 })),
  }),
  env: { OPENAI_API_KEY: t.String({ minLength: 1, secret: true }) },
  setup: ({ provide, options, env }) => {
    const client = new OpenAI({
      apiKey: env.OPENAI_API_KEY,
      ...(options.maxRetries !== undefined && { maxRetries: options.maxRetries }),
      ...(options.baseURL && { baseURL: options.baseURL }),
      ...(options.organization && { organization: options.organization }),
    })
    provide(Ai, {
      name: 'openai',
      defaultModel: options.model ?? 'gpt-6.2-astra',
      async generate(request) {
        return responseOf(
          await client.responses.create(paramsOf(request), { signal: request.signal }),
        )
      },
      async *stream(request): AsyncIterable<AiStreamEvent> {
        const stream = await client.responses.create(
          { ...paramsOf(request), stream: true },
          { signal: request.signal },
        )
        let final: Response | undefined
        for await (const event of stream) {
          if (event.type === 'response.output_text.delta') yield { type: 'text', text: event.delta }
          else if (
            event.type === 'response.completed' ||
            event.type === 'response.incomplete' ||
            event.type === 'response.failed'
          ) {
            final = event.response
          }
        }
        if (!final) throw new Error('OpenAI ended the stream without a final response')
        if (final.status === 'failed') {
          throw new Error(
            `OpenAI failed the response: ${final.error?.message ?? 'no reason given'}`,
          )
        }
        yield { type: 'done', response: responseOf(final) }
      },
    })
  },
})
