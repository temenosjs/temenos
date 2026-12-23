# @temenosjs/anthropic

Lets your app use [Claude](https://platform.claude.com), Anthropic's models. Your code calls [`ai.generate` and `ai.stream`](https://temenosjs.github.io/temenos/guides/ai); this plugin asks the model, through Anthropic's official SDK.

## Install

```bash
bunx temenos add anthropic
```

This adds the package, writes `.use(anthropic())` in `src/app.ts` and lists `ANTHROPIC_API_KEY` in `.env.example`.

## Set it up

1. Create an API key in the [Claude Console](https://platform.claude.com). Set a spending limit there too.
2. Put it in `.env`, and in your host's settings for production:

   ```bash
   ANTHROPIC_API_KEY=sk-ant-...
   ```

## Usage

```ts
// src/app.ts
import { anthropic } from '@temenosjs/anthropic'
import { createApp } from 'temenos'
import { suggestionRoutes } from './modules/books/suggestions.routes'

export const app = createApp()
  .use(anthropic()) // ANTHROPIC_API_KEY
  .use(suggestionRoutes)
```

One route that asks for an answer in a fixed shape, and one that sends the text as the model writes it:

```ts
// src/modules/books/suggestions.routes.ts
const Picks = t.Object({
  picks: t.Array(t.Object({ bookId: t.String(), reason: t.String() }), { maxItems: 3 }),
})

export const suggestionRoutes = routes('/suggestions')
  .post(
    '/',
    async ({ body }) => {
      const { output } = await ai.generate({
        system: `Pick up to three books from this list for the member.\n${catalogue}`,
        prompt: body.wish,
        schema: Picks, // the answer has this shape, and TypeScript knows it
        effort: 'low',
      })
      return { picks: output.picks.filter((p) => books.has(p.bookId)) }
    },
    {
      body: t.Object({ wish: t.String({ maxLength: 500 }) }),
      rateLimit: { max: 10, per: '1h', by: 'user' }, // each call costs money
    },
  )
  // the answer, sent piece by piece as the model writes it
  .post(
    '/summary',
    async function* ({ body }) {
      yield* ai.stream({ system: 'Summarise for a library member.', prompt: body.text })
    },
    {
      body: t.Object({ text: t.String({ maxLength: 20_000 }) }),
      rateLimit: { max: 10, per: '1h', by: 'user' },
    },
  )
```

- With a `schema`, `output` has that shape and TypeScript knows it. A model can still name a book that does not exist, so check ids against your own data.
- `yield* ai.stream()` answers plain text in pieces. Read it in the browser with `response.body`.
- Every call costs money. Ask for a login, and give each person a `rateLimit`.
- `effort: 'low'` is quicker and cheaper, and enough for short choices.

Put the long part that never changes, such as the instructions or the catalogue, in `system`: it is cached between calls.

## Options

| Option | Default | What it does |
|---|---|---|
| `model` | `claude-opus-5-5` | The model that answers |
| `fallbacks` | `true` | When the model declines a request, another model answers it in the same call. `false` gives you the refusal |
| `cacheSystem` | `true` | Marks the `system` text for prompt caching, so a long one costs less when it is sent again |
| `maxRetries` | `2` | How often the SDK tries again after a rate limit or a server error |
| `baseURL` | Anthropic's | Another address, such as a proxy |

A single call can choose another model: `ai.generate({ model, prompt })`.

## Environment variables

| Variable | What it is |
|---|---|
| `ANTHROPIC_API_KEY` | The API key |

The app does not start without it.

## When it fails

A call with no usable answer throws `AiError`. Uncaught, the client gets `503 AI_UNAVAILABLE` and never sees the provider's message; the cause is in the log. `error.reason` says what happened, so you can answer in your own words:

| `reason` | What happened |
|---|---|
| `refused` | The model declined the request |
| `truncated` | The answer was longer than `maxTokens` |
| `invalid_output` | The answer did not have the shape of `schema` |
| `timeout` | It took longer than `timeout` |
| `failed` | Anthropic could not be reached or answered with an error, also after the SDK's own tries. A wrong key looks like this too |

With metrics on, `temenos_ai_tokens_total` and `temenos_ai_requests_total` on `/metrics` show what is used.

## Testing

`fakeAi` answers in place of the model, so tests are quick, free and always the same:

```ts
it('suggests books we have', async () => {
  const model = fakeAi({ picks: [{ bookId: 'b1', reason: 'A desert epic' }] }) // the answer
  const t = testApp(app, { overrides: [[Ai, model]] }) // no key, no cost

  const { data } = await t.as('asha').suggestions.post({ wish: 'something with sand' })
  expect(data?.picks[0]?.bookId).toBe('b1')
  expect(model.calls[0]?.messages[0]?.content).toBe('something with sand')
  await t.stop()
})
```

The plugin still reads its variable when the app is made, so set `ANTHROPIC_API_KEY=test` in `.env.test`, which `bun test` reads.

See the [AI guide](https://temenosjs.github.io/temenos/guides/ai) for conversations, longer answers and how to keep costs down.
