# @temenosjs/anthropic

## 1.1.0

### Minor Changes

- eea8b54: `ai.generate()` and `ai.stream()` (ADR-119): call a language model from your services with a timeout, schema-checked JSON answers typed from a TypeBox schema, one `AiError` (`503 AI_UNAVAILABLE`, with a `reason`), token counts on `/metrics` and spans when tracing is on. New plugins `@temenosjs/anthropic` (Claude, refusal fallbacks and system prompt caching on by default) and `@temenosjs/openai` (Responses API, nothing stored), added with `tmn add anthropic|openai`. `fakeAi()` in `temenos/testing` answers in tests; `tmn doctor` flags `ai.*` calls without a provider.

### Patch Changes

- Updated dependencies [eea8b54]
- Updated dependencies [eea8b54]
- Updated dependencies [0e0b1aa]
  - temenos@1.3.0
