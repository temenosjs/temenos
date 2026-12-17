import Anthropic from '@anthropic-ai/sdk'
import {
  Ai,
  type AiRequest,
  type AiResponse,
  type AiStop,
  type AiStreamEvent,
  definePlugin,
  t,
} from 'temenos'

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming
type Message = Anthropic.Beta.Messages.BetaMessage

const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

const stopOf = (reason: Message['stop_reason']): AiStop =>
  reason === 'end_turn' || reason === 'stop_sequence'
    ? 'end'
    : reason === 'max_tokens' || reason === 'model_context_window_exceeded'
      ? 'length'
      : reason === 'refusal'
        ? 'refusal'
        : 'other'

/** The answer's text: the text blocks after the last switch to a fallback model. */
function textOf(message: Message): string {
  const blocks = message.content
  let from = 0
  blocks.forEach((block, i) => {
    if (block.type === 'fallback') from = i + 1
  })
  return blocks
    .slice(from)
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
}

export function responseOf(message: Message): AiResponse {
  const usage = message.usage
  const cached = usage.cache_read_input_tokens ?? 0
  return {
    text: textOf(message),
    model: message.model,
    stop: stopOf(message.stop_reason),
    usage: {
      // Anthropic counts cache reads and writes apart from input_tokens; the contract adds them up
      inputTokens: usage.input_tokens + cached + (usage.cache_creation_input_tokens ?? 0),
      outputTokens: usage.output_tokens,
      ...(cached > 0 && { cachedInputTokens: cached }),
    },
  }
}

/** The Messages API request for one `ai.*` call. Exported for tests. */
export function paramsOf(
  request: AiRequest,
  options: { fallbacks: boolean; cacheSystem: boolean },
): Params & { betas?: string[] } {
  return {
    model: request.model,
    max_tokens: request.maxTokens,
    messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
    ...(request.system !== undefined && {
      system: [
        {
          type: 'text' as const,
          text: request.system,
          // the instructions are the part that repeats from call to call: cache them (a short
          // prompt below the model's minimum is simply not cached, at no cost)
          ...(options.cacheSystem && { cache_control: { type: 'ephemeral' as const } }),
        },
      ],
    }),
    ...((request.effort || request.schema) && {
      output_config: {
        ...(request.effort && { effort: request.effort }),
        ...(request.schema && {
          format: { type: 'json_schema' as const, schema: request.schema.schema },
        }),
      },
    }),
    ...(options.fallbacks && { betas: [FALLBACK_BETA], fallbacks: 'default' as const }),
  }
}

/**
 * Answers `ai.generate()` and `ai.stream()` with Claude, through the official Anthropic SDK. The
 * key is read from `ANTHROPIC_API_KEY`. The SDK retries rate limits, server errors and dropped
 * connections itself (`maxRetries`, default 2).
 *
 * - `model`: the default model (`claude-opus-5-5`); a call can name another.
 * - `fallbacks` (default `true`): when the model declines a request, the API answers it with its
 *   default fallback model in the same call (server-side fallback), so a refusal is rarer. Models
 *   without fallbacks run alone.
 * - `cacheSystem` (default `true`): marks the `system` instructions for prompt caching, so the
 *   repeated part of each call costs less and answers faster.
 * - A `schema` call uses structured outputs (`output_config.format`); `effort` is passed as is.
 *
 * @example
 * // src/app.ts
 * import { anthropic } from '@temenosjs/anthropic'
 *
 * export const app = createApp().use(anthropic()).use(suggestionModule)
 */
export const anthropic = definePlugin({
  name: 'anthropic',
  temenos: '^1',
  provides: Ai,
  options: t.Object({
    model: t.Optional(t.String({ minLength: 1 })),
    fallbacks: t.Optional(t.Boolean()),
    cacheSystem: t.Optional(t.Boolean()),
    maxRetries: t.Optional(t.Integer({ minimum: 0, maximum: 10 })),
    baseURL: t.Optional(t.String({ minLength: 1 })),
  }),
  env: { ANTHROPIC_API_KEY: t.String({ minLength: 1, secret: true }) },
  setup: ({ provide, options, env }) => {
    const client = new Anthropic({
      apiKey: env.ANTHROPIC_API_KEY,
      ...(options.maxRetries !== undefined && { maxRetries: options.maxRetries }),
      ...(options.baseURL && { baseURL: options.baseURL }),
    })
    const settings = {
      fallbacks: options.fallbacks ?? true,
      cacheSystem: options.cacheSystem ?? true,
    }
    provide(Ai, {
      name: 'anthropic',
      defaultModel: options.model ?? 'claude-opus-5-5',
      async generate(request) {
        const message = await client.beta.messages.create(paramsOf(request, settings), {
          signal: request.signal,
        })
        return responseOf(message)
      },
      async *stream(request): AsyncIterable<AiStreamEvent> {
        const stream = client.beta.messages.stream(paramsOf(request, settings), {
          signal: request.signal,
        })
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            yield { type: 'text', text: event.delta.text }
          }
        }
        yield { type: 'done', response: responseOf(await stream.finalMessage()) }
      },
    })
  },
})
