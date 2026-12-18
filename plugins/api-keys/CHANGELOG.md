# @temenosjs/api-keys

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
