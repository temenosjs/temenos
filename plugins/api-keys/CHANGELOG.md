# @temenosjs/api-keys

## 1.1.2

### Patch Changes

- 919122c: Fuller READMEs: usage step by step, every option in a table, and links to the new guide of each plugin.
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

- d889f5b: Security fixes from a review of auth, tenants and the gateway (ADR-146):
  
  - An API key's scopes now hold behind a gateway and across `service()` calls. Before, the next service saw the user without the key, so `requireScope()` there let a key with fewer scopes through. The service token now carries the key's prefix, id, tenant, scopes and `data`, and `currentApiKey()` answers in the next service too.
  - `@temenosjs/oauth`: the `redirect` of a login link could leave the site through a tab, newline or backslash (`/%09/evil.example`), since a browser drops those from a URL. Such targets now land on `/`.
  - `@temenosjs/gateway` (`auth: 'verify'`) no longer passes the `x-api-key` header on, and builds the outgoing request from its parts, so no credential header can reach the services.
  - A service answers `404` to calls through a gateway on its health, readiness and metrics routes, whatever their configured path (the gateway only knew the default paths).
  - `@temenosjs/jwt`: a token without a `sub` logs nobody in (it was a user with id `''`); a `secret` shorter than 32 bytes logs a warning.
  - `@temenosjs/api-keys`: a record whose user has no id logs nobody in.
  - Idempotency keys are kept per user and tenant, so the same person in two workspaces never gets the other's stored answer.
- Updated dependencies [b4cc838]
- Updated dependencies [b8982d3]
- Updated dependencies [ea98ea5]
- Updated dependencies [d889f5b]
  - temenos@1.11.0

## 1.1.0

### Minor Changes

- a63186d: Several ways to sign in, and richer API keys (ADR-131):
  
  - An app may install more than one Auth provider, such as `betterAuth(auth)` for browsers and `apiKeys(...)` for scripts. A provider that claims a request (an API key) answers alone; the others are asked in the order they were added. Roles come from the provider that found the user, and the CSRF checks follow it. `tmn add` adds a second auth plugin beside the first.
  - `AuthSession.tenant`: a credential that belongs to a tenant makes it the request's tenant, and a request for another tenant (`tenantFromPath`) is `403 TENANT_MISMATCH`.
  - `@temenosjs/api-keys`: `prefix` takes a list (`['sk_live', 'sk_test']`) and `find(hash, { prefix })` is told which matched; a record may carry `id`, `tenant`, `scopes` and `data`, read with `currentApiKey()` or `apiKeyOf(user)`; `requireScope()` is a guard for scopes.

### Patch Changes

- Updated dependencies [a63186d]
- Updated dependencies [15f0553]
- Updated dependencies [c380886]
- Updated dependencies [e0f1120]
- Updated dependencies [022cc01]
- Updated dependencies [9f13508]
  - temenos@1.6.0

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
