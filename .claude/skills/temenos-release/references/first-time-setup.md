# First-time npm setup

Do these with the user; steps marked (user) need their accounts and can't be done for them.

## 1. Names

- Check availability: `npm view temenos` (E404 = free), `npm view @temenosjs/drizzle`.
- (user) Create the npm organization `temenosjs` on npmjs.com (gives the `@temenosjs` scope).
  The `@temenos` scope belongs to another account, which is why the plugins are under `@temenosjs` (ADR-089).
- Reserve the unscoped name early with a placeholder **only if the user approves**:
  `temenos@0.0.0` containing a README ("in development") — publishing rules above apply.
- (user) GitHub org/repo; optional docs domain.

## 2. Account security

- (user) 2FA on the npm account (auth-and-writes).
- (user) Add any co-maintainers to the org with least privilege.

## 3. Package metadata (every package)

`name`, `version`, `description`, `keywords` (`elysia`, `bun`, `framework`, plugins also
`temenos-plugin`), `license: MIT`, `repository` (with `directory` for monorepo packages),
`homepage` (docs URL), `bugs`, `author`, `engines.bun`, `files`, `exports`, `types`,
`peerDependencies`, `publishConfig: { "access": "public", "provenance": true }` (scoped
packages are private by default without `access: public`).

## 4. Changesets

```bash
bunx changeset init
```
`.changeset/config.json`: `"access": "public"`, `"baseBranch": "main"`, link `temenos` and
`@temenosjs/*` with `fixed` or `linked` groups per the versioning policy (core + official plugins
share majors).

## 5. CI release workflow (`.github/workflows/release.yml`)

- Trigger: push to `main` with changesets (Changesets action opens a "Version packages" PR;
  merging it publishes) — or a manual `workflow_dispatch` the user runs.
- Steps: checkout → setup Bun → install → gates (typecheck, lint, tests, type tests, build) →
  tarball checks → publish.
- Auth: **npm trusted publishing (OIDC)** if available for the account (verify current npm docs)
  — no long-lived token; provenance attached automatically. Otherwise an automation token in
  GitHub secrets (user creates it), `NPM_CONFIG_PROVENANCE=true`, `permissions: id-token: write`.
- Bun publishing: `changeset publish` calls `npm publish` per package; confirm `workspace:*`
  ranges are replaced with real versions in the packed `package.json` (check with `npm pack`).

## 6. Dry run

`bunx changeset version` on a throwaway branch + `npm pack` all packages + install into a
scratch app. Delete the branch afterwards.
