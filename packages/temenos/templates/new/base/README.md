# {{title}}

A [Temenos JS](https://temenosjs.github.io/temenos/) app: Bun, Elysia and a fixed module layout.

## Start

```bash
bun install
cp .env.example .env   # then fill in the values
# @if service=no
# @if database=postgres
docker run -d --name {{name}}-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB={{dbname}} postgres:17   # or set DATABASE_URL to your own
# @end
# @if database=mysql
docker run -d --name {{name}}-db -p 3306:3306 -e MYSQL_ROOT_PASSWORD=password -e MYSQL_DATABASE={{dbname}} mysql:8.4   # or set DATABASE_URL to your own
# @end
# @if auth=better-auth
bun run tmn db generate && bun run tmn db migrate   # the login tables
# @end
# @end
bun run dev            # http://localhost:3000, API reference at /docs
```

## Commands

| | |
|---|---|
| `bun run dev` | run with reload (`tmn dev`, `NODE_ENV=development`) |
| `bun run build` | bundle into `dist/` (`tmn build`) |
| `bun run start` | run the bundle for production (`tmn start`, `NODE_ENV=production`) |
| `bun test` | run the tests |
| `bun run typecheck` | check the types |

## Docker

```bash
docker build -t {{name}} .     # needs bun.lock: run bun install first and commit it
docker run --env-file .env -p 3000:3000 {{name}}
```

Pass every variable at run time; `.env` is not copied into the image. The `Dockerfile` explains the rest.

## Layout

Every feature is a module in `src/modules/<name>/` with exactly four files: `<name>.routes.ts`,
`<name>.service.ts`, `<name>.schema.ts`, `<name>.test.ts`. Routes call the service; the service holds the logic.
