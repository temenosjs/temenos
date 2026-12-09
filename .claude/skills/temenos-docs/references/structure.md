# Site map

Organized by what the reader is trying to do (tutorials, how-to guides, concepts, reference).
Each page has one job. Don't mix a tutorial with reference tables.

```
Home                         one-screen pitch: what Temenos is, 15-line code sample, 3 reasons,
                             "Get started" button, link to "Coming from NestJS"

Get started
  Installation               requirements (Bun version), `bunx temenos new`, what was created
  Your first API (tutorial)  build a small API in ~30 min: one resource, one module with a rule,
                             typed errors, auth, a test, docs at /docs, Eden client
  Project structure          the folders and the 4-file module rule, with the Nest mapping table
  Build with AI              using the AI kit: AGENTS.md, skills, llms.txt, tmn mcp; prompts that
                             work; works with Claude, Codex, Cursor, others

Guides (how-to, one task per page)
  Routes & route options     routes(), public, role, errors, rateLimit, idempotent, cache, timeout
  Resources (CRUD)           resource(), access, filters, overriding, eject
  Services                   plain objects, imports, transactions, testing with spyOn
  Validation & schemas       t, common schemas, fromTable, transform, refine, listQuery, Zod
  Errors                     built-in exceptions, errors({...}), DB mapping, response shape, codes
  Database                   Drizzle setup, migrations, transactions, columns helpers, pagination
  Authentication             Better Auth, JWT, user type, roles
  Authorization              role, access, ownership checks
  Security                   headers, CORS, CSRF, rate limiting, crypto, webhooks
  Events                     event, emit, on, outbox
  Jobs & scheduling          job, queue, cron, retries, locks
  Email & SMS                contracts, providers, templates, queueing, dev mode
  File uploads & storage     t.File, storage, signed URLs, direct uploads
  Caching & Redis            cache.wrap, Redis plugin, failure behavior
  Configuration (env)        defineEnv, secrets, plugin env
  Logging & observability    logs, requestId, redaction, /health /ready /metrics, Sentry
  OpenAPI & typed clients    docs, Eden on the frontend, typed error codes
  Testing                    testApp, factories, fakes, t.as, rollback DB, contract suites
  Deployment                 tmn build --binary, Docker, env, migrations, graceful shutdown
  Upgrading                  tmn upgrade, codemods, per-version upgrade notes

Concepts (explanation: why it works this way)
  Philosophy                 principles; what Temenos deliberately doesn't do (DI, decorators)
  Request lifecycle          diagram: request → context → auth → validation → handler → response
  Plugins & contracts        how .use() works, contracts vs providers, namespacing
  Transactions & context     AsyncLocalStorage, outbox
  Elysia underneath          what's plain Elysia, using any Elysia plugin, upgrade policy

Plugins
  Official plugins           one page per @temenos/* plugin (template: plugin page)
  Writing a plugin           definePlugin, providers, testing, publishing, shipping a skill
  Community plugins          how to list one (keyword temenos-plugin)

Reference (complete, exact, generated where possible)
  API                        generated from TSDoc, one page per entry point (temenos,
                             temenos/schemas, temenos/time, temenos/testing, plugins)
  Route options              every macro option: type, default, example, OpenAPI effect
  CLI                        every command, flags, --json output shape, exit codes
  Error codes                every code the framework and official plugins emit
  Environment variables      core + per plugin
  Defaults                   every default from DESIGN with how to change it
  MCP tools                  every tmn mcp tool: input/output schema

Coming from NestJS           concept mapping, side-by-side code for a full module, what's
                             different and why, step-by-step migration of a Nest module

Recipes                      short, complete solutions: pagination with search, soft delete +
                             restore, file upload to S3, payment webhook, multi-step checkout with
                             transaction, sending a daily digest, idempotent order API
FAQ                          performance, Node support, Elysia upgrades, why no DI, Zod vs TypeBox
Changelog                    generated from Changesets
```

## Release checklist (check with the user before each release)

- [ ] Every export in DESIGN §3 has a reference entry with an example
- [ ] Every route option, CLI command, MCP tool, error code, env variable documented
- [ ] Every official plugin has a page (install, options, env, what it adds, example)
- [ ] Guides updated for every changeset in the release
- [ ] Upgrade notes for breaking changes, with codemod info
- [ ] All snippets typecheck and pass; no dead links
- [ ] `llms.txt` / `llms-full.txt` regenerated and shipped in the package
- [ ] AI kit skills (`packages/temenos/ai/`) consistent with the docs
- [ ] Package READMEs: one-paragraph intro, install, minimal example, link to the site
