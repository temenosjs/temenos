---
name: temenos-release
description: Release the Temenos framework and its @temenosjs plugins to npm - reserving names, versioning with Changesets, building, verifying tarballs, prerelease and stable publishing with provenance, post-release checks, and installing the published packages into the user's own project. Use when asked to publish, release, cut a version, set up npm publishing, or switch a project to the published Temenos packages.
---

# Releasing Temenos

Publishing is public and hard to undo (npm allows unpublishing only in limited cases, and a
version number can never be reused). **Never run `npm publish`, `bun publish`,
`changeset publish`, or trigger a release workflow without the user's explicit approval in
this session for that specific release.** Everything up to that point you may prepare.

Works with any coding agent; the repo's `AGENTS.md` points here.

## Flows

| The user wants to… | Follow |
|---|---|
| Set up npm for the first time (names, org, tokens, CI) | `references/first-time-setup.md` |
| Release a version (`next` prerelease or stable) | "Release" below + `references/checks.md` |
| Use the published packages in their project | `references/consume.md` |
| Fix a bad release | `references/recovery.md` |

## Release

1. **Confirm scope with the user:** which packages, `next` (prerelease, e.g. `0.3.0-next.2`) or
   `latest`, and the intended version bump. Before 1.0: minor = may break, patch = fixes.
2. **Pre-flight** (`references/checks.md` §Pre-flight): clean git tree on the release branch,
   all quality gates green, docs release checklist done (temenos-docs), AI kit synced, upgrade
   notes written for breaking changes, and a codemod in `packages/temenos/codemods/` for every
   breaking change that can be rewritten mechanically (`tmn upgrade --codemods` applies it).
3. **Version:** `bunx changeset version` (or `bunx changeset pre enter next` first for
   prereleases). Review the generated versions and CHANGELOGs with the user.
4. **Build and verify tarballs** (`references/checks.md` §Tarballs): `npm pack` every package,
   inspect contents, install the tarballs into a scratch app created by the packed CLI, run its
   tests. This catches missing files and broken `exports` before users do.
5. **Ask for approval** with a short summary: packages + versions, dist-tag, notable changes,
   checks passed. Wait for a clear yes.
6. **Publish:** preferably by starting the `release` workflow on `main` (GitHub Actions, or
   `gh workflow run release.yml`): it runs the gates and publishes to `next` with provenance
   (`references/first-time-setup.md` §CI). Locally only if the user
   asks: `bunx changeset publish` (npm 2FA prompt is for the user).
7. **Post-release** (`references/checks.md` §After): verify on npm, install from the registry
   into a scratch app, smoke-test, check docs deployed, announce text drafted for the user.

## Rules

- Official plugins share the core's major version; release them together when the plugin API
  or a contract changes.
- Never publish from a dirty tree, a non-release branch, or with failing gates.
- Never bump `elysia` peer ranges in a release without the full gate suite passing on that range.
- Never store npm tokens in the repo; prefer npm trusted publishing (OIDC) from CI if available.
