# @temenosjs/anthropic

## 1.1.2

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0

## 1.1.1

### Patch Changes

- 12034f1: Fixes from building a real app on Temenos.
  
  - `@temenosjs/drizzle`: a nested `transaction()` and each request of a rollback test now run with their own tenant, so row-level security and schema per tenant apply there too.
  - Every export has a `default` condition, so drizzle-kit can load `@temenosjs/drizzle/columns`.
  - Dependency minimums are at least 14 days old, so apps that refuse fresh releases (`minimumReleaseAge`) can install Temenos.
  - An app can listen, or be tested again, after `testApp().stop()`: its plugins, crons, jobs and broker subscriptions start again.
  - New `guard` route and module option: checks that run before validation, so a stranger gets your `404`, not a `400`.
  - New `tenantFromPath('/orgs')` and `requireMembership(check)` for organizations as tenants.
  - `testApp(app, { auth: 'real' })` keeps the app's own login, and `t.serve()` puts the test app on a real port (rolled back too in rollback mode).
  - `temenos.config.ts` takes `database`, the folder with `drizzle.config.ts` in a monorepo; `tmn doctor` and `tmn db` work there.
  - `tmn gen module` no longer puts the module's API shapes into `src/database/schema.ts`; `tmn db generate` stops and prints the line to add when a module's table is not exported there.
  - The Better Auth template and docs say to pass `admin({ defaultRole: 'member' })`.
- Updated dependencies [12034f1]
- Updated dependencies [50b3fcb]
  - temenos@1.5.0

## 1.1.0

### Minor Changes

- eea8b54: `ai.generate()` and `ai.stream()` (ADR-119): call a language model from your services with a timeout, schema-checked JSON answers typed from a TypeBox schema, one `AiError` (`503 AI_UNAVAILABLE`, with a `reason`), token counts on `/metrics` and spans when tracing is on. New plugins `@temenosjs/anthropic` (Claude, refusal fallbacks and system prompt caching on by default) and `@temenosjs/openai` (Responses API, nothing stored), added with `tmn add anthropic|openai`. `fakeAi()` in `temenos/testing` answers in tests; `tmn doctor` flags `ai.*` calls without a provider.

### Patch Changes

- Updated dependencies [eea8b54]
- Updated dependencies [eea8b54]
- Updated dependencies [0e0b1aa]
  - temenos@1.3.0
