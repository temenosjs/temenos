---
'temenos': patch
---

Add `bun run pack:smoke`: packs both packages, installs the tarballs into a project outside the
workspace, and checks that every subpath imports, that the app runs, and that Eden types survive
the package boundary. `--lib-check` also type-checks the published `.d.ts` files.
