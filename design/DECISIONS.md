# Decisions

Format: see `.claude/skills/temenos-build/references/templates.md`.

## ADR-000: Starting decisions
- Date: 2026-12-09
- Status: accepted (by owner)
- Decision: Temenos is an opinionated backend framework on Bun + Elysia, Bun only, MIT license.
  Plain-object services with imports (no DI container, decorators or inject lists). Fixed
  NestJS-like structure: every module has routes, service, schema and test files. One way to
  add anything: `.use()`; plugins via `definePlugin`. Ships an AI kit for any coding agent.
  Clean framework repo: no example or reference apps; test fixtures only.
- Consequences: see design/DESIGN.md.

## ADR-001: Users can give Temenos their own name — deferred
- Date: 2026-12-09
- Status: deferred (by owner) — not in 1.0; revisit after 1.0
- Idea: (1) project brand — `brand: { name, cli }` in temenos.config.ts so `acme gen module …`
  works; (2) company distributions — `defineDistribution` packages that re-export Temenos with the
  company's name, CLI, plugins, defaults, templates and AI rules.
- Constraints if picked up: Temenos stays installed underneath (plugins depend on `temenos`; npm
  aliases break them); the real name stays visible (`--version`, doctor, AGENTS.md); keep the MIT
  notice.
- For now: nothing to build. Avoid hard-coding the CLI name in many places, so this stays easy later.

## ADR-002: Route options as Elysia macros (Spike 1, DESIGN §26.1)
- Date: 2026-12-09
- Status: proposed — one API detail needs the owner's approval (see "Needs approval")
- Context: can `role`, `public`, `errors`, `rateLimit` be typed route options that compose through
  `.use()`? Spike code: `spikes/macros/` (runtime tests + `tsc` type tests, Elysia 1.4.32).
- Findings (all verified by tests in the spike):
  1. Object/function macros (`.macro({ role: (r) => ({ beforeHandle }) })`) give fully typed route
     options: `role` is checked against the role union, `rateLimit` shape is enforced, typos fail.
     `errors` accepts a typed value (documentation-only; typed responses are Spike 3).
  2. Macro hooks work in plugins and through `.use()` into a root app.
  3. **Login-by-default cannot be a guard-level macro.** Guard/global hooks run before route-level
     macro hooks, and hooks from guard and route stack instead of overriding, so a route-level
     `public: true` cannot cancel a default `auth` guard (tried: global onBeforeHandle reading a
     marker, `auth: false` override, `public` expanding to `auth: false`: all 401 on public routes).
  4. Working approach: `routes()` registers one **local** `onBeforeHandle` that looks the current
     route up in the instance's `routes` (cached per method+path) and skips the 401 when the
     `public` marker (`detail.security: []`) is present. Needs `app.routes` / `ctx.route`, so it
     lives in `src/elysia/`. A `scoped` hook leaks into sibling modules and breaks them; keep it local.
  5. Typing: a scoped `resolve` typing `user: User` is non-null on private routes. A macro cannot
     widen it to `User | null` on public routes (stays `User`, a type lie). It *can* override the
     type: `public` sets `user: undefined`, so misuse is a compile error.
  6. Test gotcha: `app.handle(new Request('http://x/…'))` returns 404 for a dotless host such as
     `x`; fixtures must use `http://localhost/…`.
- Decision: implement as in findings 3–5.
- Needs approval (public behaviour): in a `public` route's handler, `ctx.user` is typed
  `undefined`; to read an optional logged-in user there, use `currentUser()` from the request
  context (typed `AuthUser | null`). DESIGN §12 says `user` is typed in every *non-public*
  handler, so this is consistent with it, but `currentUser()` is not in §3 yet.
- Consequences: DESIGN §7/§12 to mention `currentUser()` once approved; `routes()` implementation
  in Phase 1 follows `spikes/macros/default-auth5.ts`.
