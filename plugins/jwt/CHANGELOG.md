# @temenosjs/jwt

## 1.1.2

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

## 1.1.1

### Patch Changes

- df95388: `jwt({ jwks })` reads its URL on first use instead of when the app loads, so a gateway built as `jwt({ jwks: \`${env.MEMBERS_URL}/.well-known/jwks.json\` })` no longer stops `tmn gen infra` from reading its environment. A `jwks` value that is not a URL now answers `500` with the cause in the log, instead of treating every token as nobody.
- Updated dependencies [eea8b54]
- Updated dependencies [eea8b54]
- Updated dependencies [0e0b1aa]
  - temenos@1.3.0

## 1.1.0

### Minor Changes

- 6b60e77: Security across services (ADR-116). `@temenosjs/jwt`: `jwt({ privateKey })` signs in users with a key pair and serves `/.well-known/jwks.json`, `sign({ privateKey })`, `previousKeys` for rotation; other services verify with `jwt({ jwks })`. Messages carry the acting user signed with `SERVICE_SECRET`, so listeners run as the same user, roles included. Contract fields marked `encrypt: true` travel encrypted with `MESSAGE_ENCRYPTION_KEY`; fields marked `pii`, `secret` or `encrypt` are redacted in logs and `tmn dlq`. New `tmn contracts permissions`: a NATS user per service that may publish only what its code emits or sends. `@temenosjs/nats` now sends the user and password of `nats://user:pass@host` (the client ignored them).

### Patch Changes

- Updated dependencies [4afdafb]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [467fd22]
  - temenos@1.2.0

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

- 0aec38b: Cheaper token checks: the HS256 key is imported once instead of on every request, and a token that verified is trusted for 30 seconds (or until its `exp`, if sooner), so an authenticated request costs about 11 µs instead of 28. A token that failed is never remembered, each request gets its own copy of the claims, and a `user()` that throws still makes the request anonymous.
- Updated dependencies [c7755b8]
- Updated dependencies [ec8055d]
- Updated dependencies [0aec38b]
  - temenos@0.3.0

## 0.1.1

### Patch Changes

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
