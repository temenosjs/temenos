# Examples

Complete, working apps you can read from top to bottom and copy. Each one builds on the library API: books, members who borrow them, and fines for late returns. Every line of code on these pages is taken from a project in the repository that is type-checked and tested on every change, so what you copy runs.

| Example | You build | You learn | Time |
|---|---|---|---|
| [A library API with Postgres](/guides/example-library) | Books anyone can browse, loans with two rules | `tmn new`, `tmn gen`, `resource()`, `transaction()`, typed errors, migrations, rollback tests | 30 min |
| [Add plugins](/guides/example-plugins) | Loan mails, a daily fines job, fine payment, a cached list | `tmn add`, events, `mail.queue`, `cron`, `payments`, `cache.wrap`, testing with fakes | 30 min |
| [An AI feature with Claude](/guides/example-ai) | Book suggestions from your own catalogue | A model behind a route: secrets, fixed answer shape, cost limits, failures, tests without the API | 20 min |
| [Split into services](/guides/example-microservices) | A catalog service and a loans service that calls it | `temenos.workspace.ts`, typed calls with `service<App>()`, internal routes, service tokens, tests across processes | 30 min |
| [A system of services](/guides/example-system) | Five services: a gateway, catalog, members, loans and notifications | Events, commands, a saga, a read model, the gateway, `testSystem` with failures, `tmn gen infra` | 60 min |
| [Build with a coding agent](/guides/example-coding-agent) | A fines module, written by an agent and checked by you | The AI kit, `tmn mcp`, prompts that work, reviewing with `tmn doctor` and `tmn routes` | 15 min |

New to Temenos JS? Do [Your first API](/guides/tutorial) first: it needs no database and takes half an hour.

## What every example has in common

- **The same structure.** Each feature is a module of four files: schema, service, routes and test. The service holds the rules and knows nothing about HTTP.
- **The CLI does the wiring.** `tmn gen` writes the files and adds them to `src/app.ts`, `tmn add` installs a plugin, and `tmn doctor` checks the result.
- **Tests that read like the story.** `testApp()` runs the app in-process with a typed client, a fake login and fake mail, queue and cache. Database tests roll back.
- **No secrets in code.** Keys come from `.env`, are checked when the app starts and never appear in logs.

## Where the code is

Each example is a project under [`docs/snippets/examples/`](https://github.com/temenosjs/temenos/tree/main/docs/snippets/examples) in the repository, with the folder layout of a real app. Its tests run against Postgres in CI.

## Related

- [Recipes](/guides/recipes): short answers to single tasks
- [Build with an AI agent](/guides/build-with-ai)
- [Plugins](/guides/plugins)
