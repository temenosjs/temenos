# Code conventions (framework source)

## TypeScript

- `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`.
- ESM only. No default exports in library code (named exports are easier to re-export and document).
- No `any` in public types. Internal `any` only with a `// reason:` comment.
- Public types must produce good editor hints: prefer explicit, named generic parameters;
  simplify displayed types with a `Prettify<T>` helper where they get noisy.

## Architecture

- `src/index.ts` exports exactly DESIGN §3. A test (`test/types/public-api.test.ts`) snapshots the
  export list so accidental additions fail CI.
- `src/elysia/` is the adapter: macros, hooks (`onRequest`, `onBeforeHandle`, `mapResponse`,
  `onError`, `onAfterResponse`), type helpers. Everything else calls functions from there.
  Elysia upgrades should only touch this folder.
- Contracts live in `src/plugins/contracts/`. A contract is a TypeBox/TS interface + a token object
  (`export const Mail = defineContract<MailProvider>('mail')`).
- Services (`mail`, `sms`, …) are proxies that look up the provider in the registry at call time.
  No module-level side effects at import time.
- Request context: one AsyncLocalStorage store `{ requestId, user, tenantId, tx, outbox }`.
  Outside a request (jobs, scripts) a context is created per job run.
- No global mutable state except the registry owned by the app instance. Two apps in one process
  (tests) must not share state.

## Errors inside the framework

- Misuse by the app developer → throw `TemenosConfigError` with a message that says what to do,
  e.g. `mail.send() was called but no Mail provider is installed. Add one: tmn add resend`.
- Never swallow errors. Never log secrets.

## Naming

- Files: kebab-case. Exports: camelCase functions, PascalCase types/schemas/contracts.
- Error codes: SCREAMING_SNAKE_CASE. Event names: `module.thing.happened` (dot.case).
- Plugin packages: `@temenos/<name>`; plugin `name` field = `<name>`.

## Package.json (core)

```json
{
  "name": "temenos",
  "type": "module",
  "exports": {
    ".":         { "types": "./dist/index.d.ts",   "import": "./dist/index.js" },
    "./schemas": { "types": "./dist/schemas.d.ts", "import": "./dist/schemas.js" },
    "./time":    { "types": "./dist/time.d.ts",    "import": "./dist/time.js" },
    "./testing": { "types": "./dist/testing/index.d.ts", "import": "./dist/testing/index.js" },
    "./cli":     { "types": "./dist/cli/config.d.ts", "import": "./dist/cli/config.js" }
  },
  "bin": { "tmn": "./dist/cli/bin.js", "temenos": "./dist/cli/bin.js" },
  "files": ["dist", "README.md", "LICENSE"],
  "engines": { "bun": ">=1.2" },
  "peerDependencies": { "elysia": "^1.4" },
  "sideEffects": false,
  "license": "MIT"
}
```

Plugins: `peerDependencies: { "temenos": "^<major>", "elysia": "^1.4" }` plus their own SDK as a
dependency or peer (peer when users configure the SDK themselves, e.g. better-auth, drizzle-orm).

## TSDoc on every public export

```ts
/**
 * Defines the errors a module can throw. Each entry becomes a typed exception class
 * with a stable `code`, documented in OpenAPI and typed in Eden clients.
 *
 * @example
 * export const LoanError = errors({
 *   ALREADY_BORROWED: [409, 'This book is already on loan'],
 * })
 * throw LoanError.ALREADY_BORROWED()
 */
```

Examples in TSDoc must be real, compiling code (they feed the API reference).

## Commits

Conventional commits: `feat(core):`, `fix(drizzle):`, `docs:`, `test:`, `chore:`, `refactor:`.
One task → one or a few focused commits.
