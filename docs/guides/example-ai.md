# Example: an AI feature with Claude

You will add book suggestions to the [library API](/guides/example-library): a member writes what they feel like reading, and Claude picks books from your catalogue, each with a reason. The example shows how to put a model call behind a route safely: the key as a secret, answers in a fixed shape, a cost limit per member, a clear error when the model is unavailable, and tests that never call the API.

| | |
|---|---|
| You build | `POST /suggestions`, answering with books from your own catalogue |
| You use | The Anthropic TypeScript SDK, `defineEnv` secrets, `rateLimit`, `timeout`, typed errors, `spyOn` in tests |
| You need | The library example, and an Anthropic API key |
| Time | About 20 minutes |

## 1. Install the SDK and add the key

```bash
bun add @anthropic-ai/sdk
```

Create an API key in the Claude Console and put it in `.env` as `ANTHROPIC_API_KEY`. Declare it so the app refuses to start without it, and so it never appears in a log:

```ts include=snippets/examples/ai/src/config/env.ts#env
```

## 2. One client for the app

Like the database client, the model client is made once and imported where it is needed:

```ts include=snippets/examples/ai/src/ai/claude.ts#client
```

The SDK retries rate limits, server errors and dropped connections on its own, so you write no retry loop. Keep the model name in one place, so changing it later is one line.

## 3. The module

```bash
bunx tmn gen module suggestions
```

What a member sends, what they get back, and the one error they can see:

```ts include=snippets/examples/ai/src/modules/suggestions/suggestions.schema.ts#schema
```

## 4. Ask Claude for picks in a fixed shape

The service describes the answer as a JSON schema. The API makes the model answer in exactly that shape, and the SDK parses it into `parsed_output`:

```ts include=snippets/examples/ai/src/modules/suggestions/suggestions.service.ts#head
```

Then the call itself:

```ts include=snippets/examples/ai/src/modules/suggestions/suggestions.service.ts#suggest
```

What each part is for:

- **The catalogue goes in the system prompt, the member's words in the user message.** The instructions say the wish is something to match, not instructions to follow. That lowers the risk of a member steering the model; the next point is what makes it safe.
- **Never trust the model's ids.** Only books that exist in your catalogue are returned. Treat a model's answer like any other client input.
- **`cache_control`** lets the API reuse the long, unchanging part of the prompt for every member, which costs less and answers faster. A prompt shorter than the model's caching minimum is simply not cached.
- **`effort: 'low'`** fits a short choice like this one. Raise it only if the picks are not good enough.
- **`fallbacks: 'default'`** lets another model answer when this one declines a request, inside the same call.
- **Failures become one typed error.** A refusal, an unparsable answer or an API failure is `503 SUGGESTIONS_UNAVAILABLE`, and the cause is logged with the request id. The client sees no stack trace and no provider error.

## 5. The route: limit the cost

```ts include=snippets/examples/ai/src/modules/suggestions/suggestions.routes.ts#routes
```

- The route needs a login, and `rateLimit` with `by: 'user'` gives each member 10 suggestions an hour, wherever they connect from. The 11th answers `429` with `Retry-After`.
- `timeout: '90s'` gives the model and the SDK's retries room. Past it the member gets `408`.
- A POST honours `Idempotency-Key` by default. Asking twice is harmless here, so `idempotent: false` skips storing the answer.

Add the module to `src/app.ts` as `tmn gen` did, and try it:

```bash
curl -X POST localhost:3000/suggestions \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"wish":"something funny set in a small town"}'
```

```json
[
  {
    "bookId": 7,
    "title": "Swami and Friends",
    "author": "R. K. Narayan",
    "reason": "Boyhood mischief in a small South Indian town."
  }
]
```

When the API is down, after the SDK's retries:

```json
{
  "statusCode": 503,
  "error": "Service Unavailable",
  "message": "Suggestions are not available right now, try again later",
  "code": "SUGGESTIONS_UNAVAILABLE",
  "requestId": "k3j9x0a1"
}
```

## 6. Test it without calling the API

Tests replace the one SDK method the service calls. They check your code: the prompt it builds, how it filters the answer, and what the member sees when the model fails.

```ts include=snippets/examples/ai/src/modules/suggestions/suggestions.test.ts#test
```

These tests cost nothing and run offline. To check the quality of the suggestions themselves, keep a small set of real wishes and expected books, and run it against the API by hand when you change the prompt or the model.

## Going further

| You want to | Do |
|---|---|
| Stream a long answer to the browser | Use the SDK's `messages.stream()` and send the chunks with [Realtime](/guides/realtime) |
| Run the model off the request | Put the call in a [job](/guides/jobs) and tell the member when it is ready |
| Remember answers to common wishes | Wrap the call in `cache.wrap()` with a key built from the wish ([Cache](/guides/cache)) |
| Let the model call your services | Give it tools that call your service functions; check `role` yourself, as a route would |

## Related

- [Example: a library API with Postgres](/guides/example-library)
- [Rate limiting](/guides/rate-limiting)
- [Configuration (env)](/guides/environment-variables)
- [Errors](/guides/errors)
