# Elysia underneath

Temenos JS adds structure around Elysia. It does not hide it. This page says what is plain Elysia, what Temenos JS adds and what happens when Elysia upgrades.

## What is plain Elysia

- `createApp()` and `routes()` return Elysia instances. `.get()`, `.post()`, `.use()`, `.derive()`, `.onBeforeHandle()` and the rest are Elysia's own, and Temenos JS never wraps them.
- Any Elysia plugin works with `.use()`.
- `typeof app` gives the typed client types ([Your first API](/guides/tutorial)). The typed client is Elysia's.
- Schemas are Elysia's `t` (TypeBox), plus a few extras. Zod works through Standard Schema.

```ts include=snippets/concepts/elysia.ts#plain
```

## What Temenos JS adds

| Added | How |
|---|---|
| Request context, login, roles | Hooks and route options that `createApp()` installs |
| Route options such as `public`, `role`, `rateLimit`, `idempotent`, `cache`, `timeout` | Elysia macros, available on `routes()` |
| The standard error body | An error handler, with typed errors from `errors()` |
| Plugins with options, env and lifecycle | `definePlugin()`, a plugin that is also an Elysia plugin |
| API reference | Elysia's OpenAPI plugin, filled in from your routes and errors |

A route you add with plain Elysia is still inside the app, so the defaults apply to it: request id, error body, security headers, rate limit. A route made with `routes()` that sets no access option requires a login; a plain Elysia route has no route options, so protect it with a `beforeHandle` of your own.

## Where the framework touches Elysia internals

Only `packages/temenos/src/elysia/` uses Elysia hooks, macros and type internals. Everything else in Temenos JS is ordinary TypeScript. That is the upgrade policy: a new Elysia version should change one folder, not the framework.

- Temenos JS declares which Elysia versions it works with (`elysia` is a peer dependency, `^1.4`). `tmn doctor` checks that the installed one fits (`elysia-version`).
- `tmn upgrade` shows what a Temenos JS release needs ([CLI](/guides/cli)).

## When to step outside

Use plain Elysia when you need something Temenos JS has no option for, such as a one-off route with its own hooks. Mount it with `.use()`. If you find yourself doing the same thing in every route, that is a hint to write a [plugin](/guides/plugins).

## Related

- [Philosophy](/guides/philosophy)
- [Routes](/guides/routes)
- [Plugins](/guides/plugins)
