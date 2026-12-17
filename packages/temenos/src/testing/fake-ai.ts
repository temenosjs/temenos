import type { AiProvider, AiRequest, AiResponse } from '../plugins/contracts'

/** What a fake answers: text, or any other value (sent as JSON, for `schema` calls). */
export type FakeAiReply = string | number | boolean | object | null

/** An Ai provider for tests: no model is called, every request is kept in `calls`. */
export interface FakeAi extends AiProvider {
  /** Requests received, oldest first (`model` filled in, `schema` as JSON Schema). */
  readonly calls: AiRequest[]
  /**
   * The next call answers this instead of the reply: give `{ stop: 'refusal' }` for a refusal,
   * `{ stop: 'length' }` for a cut-off answer, or an `Error` to make the provider fail.
   */
  next(answer: Partial<AiResponse> | Error): void
  clear(): void
}

const tokensOf = (text: string) => Math.max(1, Math.ceil(text.length / 4))

/**
 * A fake model for `testApp`. `reply` is what it answers: a string, a value (sent as JSON, for a
 * `schema` call) or a function of the request. Tokens are counted as characters / 4. Pieces of
 * a streamed answer are the reply's words.
 *
 * @example
 * import { Ai } from 'temenos'
 * import { fakeAi, testApp } from 'temenos/testing'
 *
 * const model = fakeAi({ picks: [{ bookId: 'b1', reason: 'Funny and short' }] })
 * const t = testApp(app, { overrides: [[Ai, model]] })
 * // ... call the route, then:
 * expect(model.calls[0]?.messages[0]?.content).toContain('funny')
 */
export function fakeAi(
  reply: FakeAiReply | ((request: AiRequest) => FakeAiReply | Promise<FakeAiReply>) = 'ok',
): FakeAi {
  const calls: AiRequest[] = []
  const queued: (Partial<AiResponse> | Error)[] = []

  async function answer(request: AiRequest): Promise<AiResponse> {
    calls.push(request)
    const once = queued.shift()
    if (once instanceof Error) throw once
    const value = typeof reply === 'function' ? await reply(request) : reply
    const text = once?.text ?? (typeof value === 'string' ? value : JSON.stringify(value))
    const input = request.messages.map((m) => m.content).join('\n') + (request.system ?? '')
    return {
      text,
      model: once?.model ?? request.model,
      stop: once?.stop ?? 'end',
      usage: once?.usage ?? { inputTokens: tokensOf(input), outputTokens: tokensOf(text) },
    }
  }

  return {
    name: 'fake',
    defaultModel: 'fake-model',
    calls,
    generate: answer,
    async *stream(request) {
      const response = await answer(request)
      if (response.stop !== 'refusal') {
        for (const piece of response.text.match(/\S+\s*|\s+/g) ?? [])
          yield { type: 'text', text: piece }
      }
      yield { type: 'done', response }
    },
    next(value) {
      queued.push(value)
    },
    clear() {
      calls.length = 0
      queued.length = 0
    },
  }
}
