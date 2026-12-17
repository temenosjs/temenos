# @temenosjs/openai

Answers Temenos `ai.generate()` and `ai.stream()` with OpenAI models, through the official OpenAI SDK and the Responses API.

```bash
bun add @temenosjs/openai
```

```ts
import { openai } from '@temenosjs/openai'

export const app = createApp().use(openai()).use(suggestionModule)
```

- Reads the API key from `OPENAI_API_KEY`.
- Options: `model` (default `gpt-6.2-astra`), `maxRetries` (the SDK's, default 2), `baseURL`, `organization`.
- Nothing is stored on OpenAI's side (`store: false`): each call carries its own conversation.
- A `schema` call uses structured outputs, in strict mode when every field is required; `effort` becomes `reasoning.effort` (reasoning models only).

See the [AI guide](https://temenosjs.github.io/temenos/guides/ai).
