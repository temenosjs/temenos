# Release checks

## Pre-flight

- [ ] On the release branch, tree clean, up to date with remote
- [ ] `bun run typecheck && bun run lint && bun test && bun run test:types && bun run build`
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

Scratch install:

```bash
tmp=$(mktemp -d) && cd $tmp
bun init -y && bun add <path>/temenos-x.y.z.tgz <path>/temenos-drizzle-x.y.z.tgz elysia
bunx tmn new demo --yes --db drizzle --auth none --json   # uses the packed CLI
cd demo && bun add <tarballs> && tmn gen resource books --json && tmn test && tmn doctor --json
```

- [ ] Types resolve in the scratch app (`tsc --noEmit`), Eden client typed
- [ ] `tmn build --binary` works

## After publishing

- [ ] `npm view temenos@<version>` shows the right version, dist-tag, provenance
- [ ] Fresh scratch app installs **from the registry** and passes the same smoke test
- [ ] Git tag pushed, GitHub release notes from CHANGELOG
- [ ] Docs site shows the new version; `llms.txt` updated
- [ ] Draft a short announcement for the user (what's new, upgrade notes link)
