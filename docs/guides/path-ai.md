# Path: an AI feature

You are adding a feature that asks a language model: suggest books, summarise a review, sort support mail. At the end a route calls the model with the key kept secret and a timeout on every call. The answer comes back in a fixed shape or streams to the client, each member has a cost limit, and the tests never call the real API.

## 1. Create the app

```bash
bun add -g temenos    # once: installs the tmn command
tmn new library-api --database postgres --auth jwt --queue pg-boss --yes --install
cd library-api && cp .env.example .env    # then fill in the values it lists
docker run -d --name library-api-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=library_api postgres:17    # or your own Postgres
tmn add anthropic --yes    # or: tmn add openai --yes
```

Put the key in `.env` (`ANTHROPIC_API_KEY`). The app refuses to start without it, and the key never appears in a log. To add AI to an app you already have, run only the last line.

## 2. Build it, in this order

1. [AI models](/guides/ai): ask a question, get an answer in a fixed JSON shape, or stream text to the client as it is written.
2. [AI models: when it fails](/guides/ai#when-it-fails): one typed error, `AiError`, with a `reason` such as `refused` or `timeout`. Uncaught, the client gets `503 AI_UNAVAILABLE` and never sees the provider's message.
3. [AI models: keep the cost down](/guides/ai#keep-the-cost-down) and [Rate limiting](/guides/rate-limiting): a limit per member on the routes that cost money, such as `rateLimit: { max: 10, per: '1h', by: 'user' }`.
4. [Cache](/guides/cache): give the same answer to the same question without paying twice.
5. [Background jobs](/guides/jobs): long work, such as summarising a whole catalogue, runs outside the request.
6. [AI models: testing](/guides/ai#testing): a fake model answers in tests, so no test calls the API or needs a key.

## 3. Copy a finished example

[An AI feature with Claude](/guides/example-ai) suggests books from your own catalogue, each with a reason. It has a cost limit per member, a clear error when the model is down, and tests that never call the API.

## 4. Before you ship

- The tokens each call uses are counted on `/metrics`: see [Health and metrics](/guides/operations). Watch them for a week before you raise the limits.
- Never put the key in the code or in the image. The platform's secret store gives it to the app at start.

## Related

- [What are you building?](/guides/start)
- [Build with an AI agent](/guides/build-with-ai), which is about coding agents writing your app, not models inside it
- [Examples](/guides/examples)
