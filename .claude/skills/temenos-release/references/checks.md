# Release checks

## Pre-flight

- [ ] On the release branch, tree clean, up to date with remote
- [ ] `bun run typecheck && bun run lint && bun run test:ci && bun run test:types && bun run build` (services up)
- [ ] `bun run audit` clean; remove entries it reports as no longer found from `scripts/audit-allowed.json`
- [ ] OpenAPI snapshots unchanged or intentionally updated
- [ ] Benchmarks re-run if core changed (no regression > 5%)
- [ ] Docs release checklist done (temenos-docs `structure.md`), `llms.txt` regenerated
- [ ] AI kit (`packages/temenos/ai/`) matches the API; AI eval re-run for minor/major releases
- [ ] Upgrade notes + codemods for breaking changes
- [ ] Peer ranges (`elysia`, `temenos` in plugins) correct and tested

## Tarballs

For each package:

```bash
cd packages/temenos && npm pack --json      # note filename + file list
```

- [ ] Contains only `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md`, and `ai/` + `llms.txt` for core
- [ ] No `src/`, tests, `.env`, snapshots, spikes
- [ ] `package.json` inside: real versions (no `workspace:*`), `exports` paths exist, `bin` file
      exists with `#!/usr/bin/env bun` and is executable
- [ ] Size reasonable (compare with previous release; investigate > 20% growth)

Scratch install. `CORE` and `DRIZZLE` are the absolute paths of the two tarballs, `DB_URL` an empty
throwaway Postgres database:

```bash
tmp=$(mktemp -d) && cd "$tmp"
bun init -y && bun add "$CORE" "$DRIZZLE" elysia
# `bun run tmn` is the packed CLI; `bunx tmn` without it installed would fetch a stranger's package
bun run tmn new demo --yes --database postgres --auth none --queue none --json
cd demo
# the app depends on the registry versions, which do not exist before the first publish
bun -e 'const p = await Bun.file("package.json").json()
p.overrides = { temenos: process.env.CORE, "@temenosjs/drizzle": process.env.DRIZZLE }
await Bun.write("package.json", JSON.stringify(p, null, 2))'
bun install
bun run tmn gen resource books --json
sed "s|^DATABASE_URL=.*|DATABASE_URL=$DB_URL|" .env.example > .env
bun run tmn db generate && bun run tmn db migrate
bun run typecheck && bun run tmn test && bun run tmn doctor --json && bun run tmn build --binary
```

- [ ] Types resolve in the scratch app (`tsc --noEmit`), Eden client typed
- [ ] The last line passes, and `dist/demo` exists

## After publishing

- [ ] `npm view temenos@<version>` shows the right version, dist-tag, provenance
- [ ] Fresh scratch app installs **from the registry** and passes the same smoke test
- [ ] Git tag pushed, GitHub release notes from CHANGELOG
- [ ] Docs site shows the new version; `llms.txt` updated
- [ ] Draft a short announcement for the user (what's new, upgrade notes link)
