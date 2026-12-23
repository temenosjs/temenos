# Site map

Organized by what the reader is trying to do (tutorials, how-to guides, concepts, reference).
Each page has one job. Don't mix a tutorial with reference tables.

```
Home                         one-screen pitch: what Temenos JS is, 15-line code sample, 3 reasons,
                             "Get started" button

Get started
  Installation               install the CLI (`bun add -g temenos`), `tmn new`, first feature; `bunx` second
  The tmn command line       (cli) second in the sidebar: the CLI is the way in. Commands in guides are
                             `tmn ...`; keep `bunx temenos` for CI, MCP config and upgrades (the app's version)
  What are you building?     (start) one card per path; links every path-* page
  Choose your setup          (setup) builder that prints `tmn new` + `tmn add` commands
  Your first API (tutorial)  build a small API in ~30 min: one resource, one module with a rule,
                             typed errors, auth, a test, docs at /docs, Eden client
  Your first API, part 2     (tutorial-2) the same app on Postgres, own error code, sign-up and
                             login, seed, rollback tests, deploy

Recipes                      (recipes) ~20 task recipes, each a snippet + test in docs/snippets/recipes;
                             the index table at the top is filtered by <TableFilter scope=".recipe-index">.
                             A new recipe adds a row there.
Sidebar groups (docs/.vitepress/guides.ts): Start, Paths, Examples, then one group per part of an
app (Routes and requests, Data, Errors, Login and security, Background and realtime, Services,
Testing, Running in production, Microservices), then Tools, Plugins, Concepts. Search synonyms
(login -> auth, cron -> jobs, ...) live in searchOptions.processTerm in config.mts.

Paths (path-*, one per goal: create command, plugins, guides in order, example, before you ship)
  api · saas · ai · background · integrations · services
  The cards and the builder read docs/.vitepress/theme/start.ts; docs/scripts/start.test.ts runs
  every `tmn new` and `tmn add` on these pages against the real CLI. A new `tmn new`
  choice or plugin goes there too.
  Project structure          the folders and the 4-file module rule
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
  Philosophy                 principles; what Temenos JS deliberately doesn't do (DI, decorators)
  Request lifecycle          diagram: request → context → auth → validation → handler → response
  Plugins & contracts        how .use() works, contracts vs providers, namespacing
  Transactions & context     AsyncLocalStorage, outbox
  Elysia underneath          what's plain Elysia, using any Elysia plugin, upgrade policy

Plugins
  Official plugins           one page per @temenosjs/* plugin (template: plugin page)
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
- [ ] Package READMEs (also the page of the plugin on the site): Install, Set it up, Usage, Options, Environment variables, When it fails, Testing, as in `plugins/twilio/README.md`. Code is copied from a tested `#region`; add the plugin to the list in `docs/snippets/plugin-pages/readme.test.ts`, which checks it
