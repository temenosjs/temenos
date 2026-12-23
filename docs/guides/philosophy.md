# Philosophy

Temenos JS is a fixed structure and a fraction of the code, on Elysia. This page explains the principles behind its choices, so you can predict what it does and decide whether it fits your project.

## The problem

Every backend repeats the same work: an error format, validation, login checks, documentation, rate limits, background jobs, health checks. Teams write it again for each app and each writes it a little differently. People and AI agents then lose time learning where things are.

## The approach

Temenos JS makes the repeated decisions once and applies them to every endpoint, in every app. The code you write is plain TypeScript: the rules of your business, not the plumbing around them.

1. **Less code through defaults, not magic.** Safe behavior is on without being asked. Anything automatic can be seen (`tmn routes`) and replaced.
2. **Plain TypeScript.** A service is a plain object. A dependency is an `import`. There are no injection lists, no decorators and no classes you must write.
3. **Elysia stays visible.** Every module is an Elysia instance. Elysia plugins and typed clients work unchanged ([Elysia underneath](/guides/elysia-underneath)).
4. **One schema, many uses.** One definition gives request validation, TypeScript types, API reference and client types.
5. **Consistency is the product.** Every endpoint has the same error body, the same login behavior, the same validation.
6. **One way to add anything.** Official plugins, community plugins and your own modules are all added with `.use()` ([Plugins and contracts](/guides/concepts-plugins)).
7. **Ready for AI agents.** A fixed structure, the files in the AI kit and `llms.txt` let an agent create and grow an app correctly ([Build with AI](/guides/build-with-ai)).

## What it means for your code

- A new feature is a folder of four files, and you know which file holds what ([Project structure](/guides/project-structure)).
- A route that does not say who may call it needs a login. Opening it is a choice you write down (`public: true`).
- Business rules live in services and know nothing about HTTP, so jobs, listeners and tests call them directly.

## What Temenos JS does not do

| Left out | Why |
|---|---|
| A dependency-injection container, `inject` lists, decorators | Imports already say what a file needs, and an editor can follow them |
| Request-scoped service instances | The request context travels with the request instead ([Transactions and context](/guides/concepts-context)) |
| Query methods on tables | You write normal Drizzle; there is one way to query |
| A global response envelope, runtime case conversion | The body you return is the body the client gets |
| Single-file modules | One shape everywhere is worth a few small files |
| Node.js | Temenos JS runs on Bun. Node support will be considered if people ask |

## Related

- [Request lifecycle](/guides/request-lifecycle)
- [Project structure](/guides/project-structure)
- [Services](/guides/services)
