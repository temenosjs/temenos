# Docs tooling

Check current versions and options before choosing (the ecosystem moves fast). Record the choice
in `design/DECISIONS.md`.

## Site generator

Requirements: markdown/MDX, code includes from files, versioned docs, fast local search,
dark mode, good code highlighting with file names and tabs, static output, simple theming.

Good candidates to evaluate (verify current status first):
- **Astro Starlight** — strong for large docs sites, built-in search, i18n, MDX.
- **VitePress** — fast, simple, popular for JS libraries.
- **Fumadocs** (Next.js) — rich components, if the team prefers React.

Pick one, set it up in `docs/` as a Bun workspace package, and apply `site-design.md` by
overriding the theme's tokens and a few components (code block header, response block,
callouts, header). Don't fork the whole theme.

## API reference

- Generate from TSDoc with **TypeDoc** (+ a markdown plugin so pages render in the site), or the
  site generator's own TypeDoc integration if it has one. Verify current packages.
- One section per entry point and per official plugin.
- Hand-written reference pages (route options, CLI, error codes, defaults, env, MCP tools) are
  built from data where possible: e.g. the error codes page from a generated JSON exported by
  the core build, the CLI page from `tmn --help --json`.

## llms.txt

- `llms.txt`: title, one-paragraph summary, then links to every page with a one-line
  description (the llms.txt convention).
- `llms-full.txt`: all guide + reference pages concatenated as markdown, snippets inlined,
  navigation chrome removed.
- Generated at docs build time; copied into `packages/temenos/` at package build so it ships
  with the npm package (`node_modules/temenos/llms.txt`), matching the installed version.
- Also served at `<docs-site>/llms.txt`.

## Versioning

- Docs for `latest` and `next`; keep the previous major after a major release.
- "Since x.y" badges for features added after 1.0.

## Search & analytics

- Built-in local search first. Add a hosted search later only if needed.
- No tracking that requires a cookie banner unless the user decides otherwise.

## Deployment

- Static hosting (e.g. GitHub Pages, Cloudflare Pages, Netlify, Vercel — user's choice).
- Deploy on release from CI; preview deploys on PRs if the host supports them.
- Domain: ask the user (e.g. `temenos.dev`), never buy or configure DNS without approval.
