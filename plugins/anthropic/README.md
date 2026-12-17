# @temenosjs/anthropic

Answers Temenos `ai.generate()` and `ai.stream()` with [Claude](https://platform.claude.com), through the official Anthropic SDK.

```bash
bun add @temenosjs/anthropic
```

```ts
import { anthropic } from '@temenosjs/anthropic'

export const app = createApp().use(anthropic()).use(suggestionModule)
```

- Reads the API key from `ANTHROPIC_API_KEY`.
- Options: `model` (default `claude-opus-5-5`), `fallbacks` (default `true`: a declined request is answered by the API's default fallback model in the same call), `cacheSystem` (default `true`: the `system` instructions are marked for prompt caching), `maxRetries` (the SDK's, default 2), `baseURL`.
- A `schema` call uses structured outputs; `effort` is passed as `output_config.effort`.

See the [AI guide](https://temenosjs.github.io/temenos/guides/ai).
