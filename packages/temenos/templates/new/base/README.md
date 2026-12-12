# {{title}}

A [Temenos](https://github.com) app: Bun, Elysia and a fixed module layout.

## Start

```bash
bun install
cp .env.example .env   # then fill in the values
bun run dev            # http://localhost:3000, API reference at /docs
```

## Commands

| | |
|---|---|
| `bun run dev` | run with reload |
| `bun run start` | run |
| `bun test` | run the tests |
| `bun run typecheck` | check the types |

## Layout

Every feature is a module in `src/modules/<name>/` with exactly four files: `<name>.routes.ts`,
`<name>.service.ts`, `<name>.schema.ts`, `<name>.test.ts`. Routes call the service; the service holds the logic.
