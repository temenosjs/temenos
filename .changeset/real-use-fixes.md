---
"temenos": minor
"@temenosjs/drizzle": patch
"@temenosjs/bullmq": patch
"@temenosjs/anthropic": patch
"@temenosjs/jwt": patch
"@temenosjs/openai": patch
"@temenosjs/pg-boss": patch
"@temenosjs/sentry": patch
---

Fixes from building a real app on Temenos.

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
