# @temenosjs/sentry

## 1.0.2

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- f8034bb: The framework is called Temenos JS now, in the docs, READMEs, `llms.txt`, the AI kit and the messages of `tmn` (ADR-193). Packages, commands, imports, and the names of alerts, metrics and message headers stay the same, so there is nothing to change in an app.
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

## 1.0.1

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

## 1.0.0

### Major Changes

- Temenos 1.0. The public API is frozen (ADR-096): nothing breaks from 0.3.2, and a breaking change from here on needs a new major version. Moving from 0.3: `bun add temenos@latest` and each `@temenosjs/*` package you use (see Upgrading).

### Patch Changes

- Updated dependencies [0a2ec99]
  - temenos@1.0.0

## 1.0.0-rc.0

### Major Changes

- Release candidate for 1.0. The public API is frozen (ADR-096): no breaking changes from 0.3.2, and from 1.0 on a breaking change needs a new major version. Try it with `bun add temenos@next`.

### Patch Changes

- Updated dependencies
  - temenos@1.0.0-rc.0

## 0.1.4

### Patch Changes

- 98c24c3: npm now links to the docs site: `homepage` points at https://temenosjs.github.io/temenos/ (each plugin at its own page there), and every README links to the matching guide.
- Updated dependencies [956001a]
- Updated dependencies [e5081df]
- Updated dependencies [98c24c3]
  - temenos@0.3.2

## 0.1.3

### Patch Changes

- 3d1a933: The README on npm is the full one, and its links point to the docs site instead of paths that only work in the repository.
- Updated dependencies [83836a7]
- Updated dependencies [3d1a933]
  - temenos@0.3.1

## 0.1.2

### Patch Changes

- Updated dependencies [c7755b8]
- Updated dependencies [ec8055d]
- Updated dependencies [0aec38b]
  - temenos@0.3.0

## 0.1.1

### Patch Changes

- The published build reads `NODE_ENV` when the app runs (it had been fixed to `"development"` at build time), so a missing DSN in production is reported again and the default `environment` is the real one.
- Updated dependencies [062b536]
- Updated dependencies [d134faa]
- Updated dependencies [f62823e]
  - temenos@0.2.0

## 0.1.0

### Minor Changes

- 781b511: First release of Temenos and its official plugins. Before 1.0 a minor release may change behaviour
  or the API; a patch release only fixes.

### Patch Changes

- Updated dependencies [781b511]
  - temenos@0.1.0
