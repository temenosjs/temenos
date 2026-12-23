# Versions checked

| Package | Version | Checked on | Notes |
|---|---|---|---|
| bun | 1.5.0 | 2026-12-20 | engines `>=1.2` (1.4 still works; CI and the Docker image use 1.5). Dotenv priority re-checked on 1.5.0 |
| typescript | 7.0.2 | 2026-12-09 | native compiler; `tsc` works for typecheck and `.d.ts` emit |
| @types/bun | 1.5.0 | 2026-12-20 | |
| Bun `RedisClient` (in bun) | 1.4.5 | 2026-12-11 | used by `@temenosjs/redis`; checked in `bun-types`: `get`, `set` (`PX`), `del`, `send` (for `EVAL`), `connect`, `close`; `enableOfflineQueue`, `connectionTimeout`. Tested against redis:7 |
| bullmq | 6.7.13 | 2026-12-11 | dependency of `@temenosjs/bullmq` with `ioredis` 6.1.1 (workers need `maxRetriesPerRequest: null`); types read from `node_modules`: custom job ids may not be integers or contain `:`, queue names may not contain `:`; `upsertJobScheduler` for cron. Tested on redis:7 |
| @sentry/bun | 11.27.0 | 2026-12-11 | dependency of `@temenosjs/sentry`; `init`, `withScope`, `captureException`, `flush`, `getClient` (read from its types); no `sendDefaultPii` option in this version |
| @biomejs/biome | 2.6.10 | 2026-12-09 | markdown files excluded from lint |
| @changesets/cli | 3.1.0 | 2026-12-09 | `changeset init` hangs non-interactively; config written by hand |
| elysia | 1.4.32 | 2026-12-09 | installed; peer range `^1.4`; depends on `@sinclair/typebox >=0.34 <1` |
| @elysiajs/eden | 1.4.9 | 2026-12-09 | installed |
| @elysiajs/openapi | 1.4.17 | 2026-12-09 | installed |
| @sinclair/typebox | 0.34.52 | 2026-12-09 | latest in 0.34 line; a separate `typebox` 1.4.8 package also exists. Elysia uses `@sinclair/typebox`. Relevant to Spike 6 |
| drizzle-orm | 0.45.4 | 2026-12-09 | dev dep of temenos + docs; peer `^0.45` of @temenosjs/drizzle |
| drizzle-kit | 0.31.11 | 2026-12-12 | dev dep of temenos (tests) and of generated apps (`^0.31`); `latest` tag; a `1.0.0-rc` line exists under `rc` with Drizzle v1. No Bun driver: `generate` needs none, `studio` needs `pg` or `postgres` (ADR-067) |
| drizzle-typebox | 0.3.3 | 2026-12-10 | installed in `@temenosjs/drizzle`; still the latest stable, no successor (a `1.0.0-beta` line exists under the `beta` tag with Drizzle v1). Needs `createSchemaFactory({ typeboxInstance: t })` with Elysia's `t` (ADR-028) |
| better-auth | 1.7.30 | 2026-12-10 | installed in `@temenosjs/better-auth` as a **peer** (users configure it). Still the latest. `auth.handler(request)`, `auth.api.getSession({ headers })` → `{ user, session }`, `auth.$context.runMigrations()`; works with `bun:sqlite` as the database. `better-auth/test` needs vitest, so tests build a real instance instead |
| zod | 4.6.7 | 2026-12-09 | not installed yet; Spike 7 |
| croner | 11.1.0 | 2026-12-11 | in `temenos` dependencies; types read from node_modules |
| @react-email/render | 2.3.2 | 2026-12-11 | optional peer of `temenos` (+ react 19.3.1); `render(el, { plainText })` run and checked |
| react-email | 6.11.21 | 2026-12-21 | written to apps by `tmn add react-email` as `^6.11.0` (6.11.0 is from 2026-09-23); since React Email 6 one package holds the components (`Html`, `Button`, `Tailwind`, ...) and re-exports `render`; `@react-email/components` is replaced by it. Heavy (esbuild, tailwindcss, its own preview CLI), so no Temenos package depends on it. Preview checked with a `Tailwind` template |
| pg-boss | 12.41.0 | 2026-12-09 | installed in `@temenosjs/pg-boss`; types read from `node_modules` (2026-12-11) |
| jose | 6.3.1 | 2026-12-10 | dependency of `@temenosjs/jwt`; zero dependencies of its own, typed. `jwtVerify`, `SignJWT`, `createRemoteJWKSet` |
| oxc-parser | 0.162.0 | 2026-12-12 | dependency of `temenos` (the CLI's `tmn gen` edits `app.ts` on its syntax tree); MIT, native binding per platform; `parseSync(file, source, { lang: 'ts' })` returns an ESTree-shaped `program` with `start`/`end` offsets (checked with non-ASCII text). TypeScript 7 has no JS compiler API. A 0.152.0 install was replaced by the latest on the owner's note |
| @anthropic-ai/sdk | 1.22.0 | 2026-12-17 | dependency of `@temenosjs/anthropic`; types read from `node_modules`: `client.beta.messages.create/stream` with `betas`, `fallbacks: 'default'` (`server-side-fallback-2026-07-01`), `output_config.{effort,format}`, `cache_control`, `fallback` content blocks, `usage.cache_read_input_tokens`. Sends the key as `Authorization: Bearer` |
| openai | 7.77.0 | 2026-12-17 | dependency of `@temenosjs/openai`; Responses API (`client.responses.create`, `stream: true` events `response.output_text.delta`/`response.completed`/`response.incomplete`/`response.failed`); `output_text` is not set on streamed responses, so text is read from `output` items |
| posthog-node | 6.8.2 | 2026-12-22 | dependency of `@temenosjs/posthog` (range `^6.3.0`, older than 14 days); source read from `node_modules`: `evaluateFlags(id, { flagKeys, onlyEvaluateLocally, groups, personProperties, groupProperties })` returns a snapshot (`keys`, `getFlag`, `getFlagPayload`, `unresolvedFlags`), `secretKey` for local evaluation, `waitForLocalEvaluationReady(ms)`; a failed `/flags` request gives an empty snapshot, not an error |
| @launchdarkly/node-server-sdk | 9.17.2 | 2026-12-22 | dependency of `@temenosjs/launchdarkly`; works on Bun (stream, events and shutdown checked against a server on a real port); `waitForInitialization({ timeout })` in seconds (its TSDoc examples say `timeoutSeconds`); a refused key (401) is retried and never rejects before the timeout; `close()` drops waiting events, so `flush()` first |
| react, react-dom | 19.3.1 | 2026-12-22 | built into the pages of `@temenosjs/better-auth` and `@temenosjs/jobs-dashboard` from `tools/user-dashboard` and `tools/jobs-dashboard`, not a dependency of them; pinned, like the ones below. Versions under 14 days old were passed over |
| @tanstack/react-table | 9.3.1 | 2026-12-22 | v9: features are registered with `tableFeatures`, `useTable` keeps the state; 9.3.3 to 9.3.5 were 0 to 2 days old |
| radix-ui, cmdk, sonner | 1.8.4, 1.1.1, 2.0.8 | 2026-12-22 | under the shadcn/ui components; sonner adds a style element by itself, which `build.ts` takes out for the page's policy |
| @fontsource-variable/inter | 5.3.1 | 2026-12-22 | the font of both dashboards, OFL 1.1; its files are in the plugins as base64 text (5.3.2 was under 14 days old) |
| simple-icons | 16.40.0 | 2026-12-22 | logos of the sign-in providers on the user dashboard, CC0; only the ones used are in the result (16.41.0 was under 14 days old) |
| tailwindcss, lucide-react | 4.3.5, 1.88.0 | 2026-12-22 | only what the page uses is in the result |
| @aws-sdk/client-sesv2 | 3.1187.0 | 2026-12-23 | peer `^3` of `@temenosjs/ses`; `SendEmailCommand` (`Content.Simple`, `FromEmailAddress`, `ReplyToAddresses`, `ConfigurationSetName`) → `MessageId`; errors carry `name` and `$metadata.httpStatusCode`; tries 3 times itself |
| SendGrid, Postmark, Mailgun, Brevo HTTP APIs | v3, current, v3, v3 | 2026-12-23 | read from their API documents: SendGrid wants `text/plain` before `text/html`, no address twice, answers 202 with `x-message-id`; Postmark `To` is one string, at most 50 addresses; Mailgun takes a form, user `api`; Brevo reads `idempotencyKey` (a UUID) from `headers` in the body and answers `duplicate_parameter` |
| mongodb | 8.0.0 | 2026-12-23 | peer `>=6 <9` of `@temenosjs/mongodb`, developed on `^7`; 8 drops the third parameter of `createIndexes`, options mixed into `createIndex`, and objects made by bson 7 (we use none of them) |
| prisma, @prisma/client | 8.0.1, 7.10.1 | 2026-12-23 | the plugin works with both (ADR-192). 8: `@prisma/orm-postgres` and four `@prisma/orm-*` of the same minor, `contract emit`, `migration plan --from`, `db migrate`; `create()` needs `+postgres15` or later in `capabilities`; `updateFirst()` without an id finds, then writes by id |
| amqplib | 2.4.4 | 2026-12-23 | peer `^2.2` of `@temenosjs/rabbitmq`: `recovery` with `initialMaxRetries` came in 2.2.0 |
