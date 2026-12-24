# Docs site design

Build the docs site to this design. The visual reference is the "Temenos JS docs website design"
canvas (https://claude.ai/artifact/CCTQpzGnVccqG6Uv1tFbPb): docs home, guide page (light + dark),
phone. The home, plugin and reference layouts below were redesigned on 2026-12-13, and the logo,
fonts, tokens and home page again on 2026-12-14, at the owner's request; they go beyond the canvas.
On 2026-12-21 the owner asked for a simpler site with one typeface: no gradients, glows or grids,
Inter for headings too, and plain sidebar groups (references: clean three-column docs sites).
Where they differ, this file wins. Implement it on top of the chosen site generator's theme by overriding its tokens and a
few components; don't fork the whole theme.

## Look in one line

Plain white pages (near-black in dark mode), one blue accent, dark code panels, hairlines instead of
shadows. One typeface (Inter) for everything but code. No gradients, glows, background grids,
frosted glass or hover lifts anywhere. No emoji, no decorative illustrations; small line icons (the
sidebar's section links, the home feature cards) are fine.

## Tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | `#FFFFFF` | `#0D0F13` | page |
| `panel` | `#F6F7F9` | `#15181E` | table headers, inline code, install box |
| `text` | `#111318` | `#ECEEF2` | body, headings |
| `muted` | `#545B6B` (`#454C5B` on home) | `#A3AAB8` | secondary text, lead, nav |
| `border` | `#E6E8EC` | `#23272F` | lines, cards |
| `accent` | `#2952F5` (hover `#1B3FC9`) | `#7C9CFF` (hover `#A5BCFF`) | links, primary button, active nav |
| `accent-bg` | `#EEF2FF` | `#151D3D` | active nav item, chips |
| `warn-bg` / `warn-border` | `#FFF8EA` / `#F0D9A8` | `#2A2110` / `#5C4515` | Warning callout |
| `code-bg` | `#0B0E14` | `#0E1118` | code blocks (dark in both themes) |
| code syntax | keyword `#8DB4FF`, function `#9FE3B9`, string `#E8B96A`, number `#F2A2A2`, comment `#8A93A6`, text `#E6E8EE`, chrome `#A9B0BF`, divider `#262B36` | | |

All text pairs meet WCAG AA (4.5:1). Keep it that way when adding colors.

## Type

- One typeface: **Inter** (`@fontsource-variable/inter`) for body, UI, headings and the wordmark.
  Body 14.5px, line-height 1.7 (the owner asked for smaller type on 2026-12-21). Headings 600-700, letter-spacing -0.01 to -0.03em. Don't add a
  display font.
- Code: **JetBrains Mono** (`@fontsource-variable/jetbrains-mono`), 13px, ligatures off so code
  reads as typed.
- Scale (desktop): home H1 up to 44px · home H2 up to 28px · page H1 28px · H2 20px · H3 16px ·
  lead 15.5px (muted) · code 12.5px · sidebar 13px · header links 13.5px · metadata 11-12.5px.
- Eyebrows: 12.5px, 600, accent, sentence case. Every doc page has one over its title: the name of
  its sidebar group ("Routes and requests"), drawn by `DocEyebrow.vue`; `eyebrow: false` in a page's
  front matter turns it off. Small uppercase labels stay only on fact labels (plugin header, API).

## Tailwind

Tailwind v4 (`@tailwindcss/vite`) styles the site's own Vue components (`theme/tailwind.css`). It
loads the theme tokens and utilities only, with no preflight, so VitePress's Markdown styles stay
intact. Utilities are `important`, because VitePress's CSS is unlayered and would otherwise win.
Token names: `page`, `panel`, `ink`, `muted`, `line`, `brand`, `brand-soft`, `brand-2`, `code`, and
fonts `sans`, `display` (Inter too, kept so old classes work), `mono` (they read the `--t-*`
variables, so light and dark follow the page). VitePress's own markup (sidebar, search, Markdown,
code blocks) stays in the small `theme/*.css` files.

The site opens in dark mode (`appearance: 'dark'`); the toggle still switches.

## Logo

From the owner's sketch (2026-12-14): a slanted T joined with an M. A horizontal bar (the T's top)
over an M whose first leg leans like the T's stem; the M is one stroke in ink and its last leg is in
the accent. Round caps and joins on a 48 grid. Files: `docs/public/logo.svg` (light), `logo-dark.svg`
(dark), `favicon.svg` (the mark, white on a near-black rounded tile). The wordmark is
"Temenos JS" in Inter 650, with "JS" in the accent (`siteTitle` in `config.mts`).

## Layout

- Header: 56px, solid page colour, one hairline. Left: logo, then the links Docs /
  Examples / Reference / Plugins (the current one in the text colour on a soft panel pill). Right:
  the ⌘K search button, the version badge (24px chip, text trimmed to cap height so it sits
  centred), theme toggle, GitHub. On a phone: logo, search icon, menu.
- Sidebar: page colour with a hairline edge. At its top, the four parts of the site (Guides,
  Examples, Reference, Plugins) with a line icon each (`SidebarLinks.vue`; the only nav on a phone).
  Group headings are plain 13.5px semibold text, not uppercase. A long guide title gets a short sidebar name in
  `SIDEBAR_LABELS` (`docs/.vitepress/guides.ts`); keep every label on one line. Guide groups collapse; "Get started" and the group of
  the current page are open. Active item = accent bar on the guide line and accent text, no fill.
- Docs pages: three columns — left nav (max 280px), content (max 880px), "On this page" (max
  260px). Below ~1100px the right column hides; on phones the left nav becomes a menu button.
- Search: our own ⌘K dialog (`SearchBox.vue`, MiniSearch), not VitePress's. One box finds guides
  and their sections, plugins, API symbols and their parameters and properties, CLI commands, error
  codes and environment variables. Tabs narrow it (All, Guides, API, Plugins, CLI, Errors and env;
  Tab cycles them), each result wears a kind badge, a title that is exactly what was typed comes
  first, and guides rank above API members. Synonyms ("login" → auth) live in
  `theme/search-terms.ts`. The index is `docs/public/search-index.json`, written last by
  `docs/scripts/search-index.ts` from the same markdown the site is built from, and loaded when the
  browser is idle. An env var or error code opens its reference page filtered to its row (`?q=`,
  read by `TableFilter.vue`). Opens with ⌘K, Ctrl K or `/`.
- Home: max width 1320px, sections 80px apart. In order: a two-column hero on the plain page (pill linking to Philosophy, headline with its second line muted, lead, two buttons, install box, facts
  counted from the plugin catalog; on the right, one module's four files in a dark window); "Start
  here", four numbered steps (Installation, Your first API, Project structure, Build with AI); the
  request explorer; feature cards with line icons (two wide, one narrow, alternating); what it costs (the benchmark
  bars); the CLI; providers
  by contract; one bordered "Get started" panel in the page's panel colour. Below
  1100px the hero stacks and centres.
- Plugins: every plugin wears a tile: its brand logo (`logos.ts`), or two letters in its contract's hue (`hue` in
  `theme/contracts.ts`), in the sidebar, the catalog and its page. The sidebar lists plugins by
  their short names under their contract ("Data", not "Database"; the contract id stays
  `Database`). The catalog is a doc page with that sidebar: a plain header (count, headline, lead, search,
  sort, one chip per category) over a hairline, then a section per contract with three cards a row
  (tile, name, package, tag, summary, copy-the-command chip, "+" to add to the stack), and a
  tray at the bottom with the `tmn add` commands for what was picked (one plugin per
  contract; needs are added).
- Plugin page: under the lead, one card with a top stripe in the contract's hue: the tile and the
  add command, contract, package, environment variables, links to API and source, and the other
  providers of the contract. Then the README with the same headings on every page (Install, Usage,
  Options): `docs/scripts/generate.ts` adds the missing headings, and an Options table read from the
  plugin's `definePlugin` schema when its README has no Options section. A folder under `plugins/`
  that is in neither `PLUGINS` nor `TOOLS` stops the build, so no plugin is left off the site.
- Reference pages: CLI opens with an index of commands; long tables have a filter field; API pages
  show the kind ("Function") as a badge over a monospace name, and lists of names as a grid.
- API pages (`docs/scripts/api-layout.ts`, after TypeDoc): every parameter and property is a field
  row, the name (accent, monospace), its short type and "optional" on the left, what it does on the
  right; a row with no description shows its type on the right. A page with a signature or an
  example has two columns from 1280px: text on the left, the signature and examples in a code
  column on the right that stays in view (`aside: false`; below 1280px the code comes first).
  "Inherited from" and "Overrides" are one quiet line, not headings.

## Components

- **Code block**: dark panel, radius 10px, header bar with file path (left) and copy button
  (44px target, right); tabs when showing a module's 4 files.
- **Response block** (unique to these docs): light panel header "Response · 409 Conflict" over
  the JSON. Every guide that shows a request shows its response.
- **Callouts**: "Note" (panel), "Warning"
  (warn colors). Title line bold 14px, body 15px. No left-border stripe style.
- **Page meta chips** under the lead: "Since x.y", "Copy page for AI" (copies the page as
  markdown), "Edit on GitHub".
- **Tables**: real `<table>`, panel header row, 1px row lines, radius 10px, monospace for codes.
- **Prev / Next** cards at the end of every guide.
- **Install box**: monospace command with a copy button (home, plugin pages).
- **Feature cards** on home: 1px border, radius 12px, a line icon in a small tile, monospace API
  hint, title, a link to the guide; the border turns accent on hover (no lift, no shadow).
- **Request explorer** on home: pick a request; five columns (rate limit, login, role, validation,
  your rule) show where it stops, over the real request and response. The answers are replayed by
  `docs/snippets/tutorial/home.test.ts`; never write one by hand.
- **Benchmark charts** (`BenchmarkBars.vue` on home and in the guide, `BenchmarkParts.vue` in the
  guide): one route of a suite at a time, every variant from best to worst with its runtime,
  Temenos JS in the accent and the others in the same grey, each bar with its number; the parts of `createApp()` as steps. All numbers, also those in the home text, come
  from `tools/benchmarks/results`. The tables stay in the guide, folded under each chart. Home says
  where Temenos JS is slower; keep that, and never leave a faster variant out.

## Behavior

- Dark by default (`appearance: 'dark'`); the toggle switches; code blocks stay dark in both.
- Search opens with ⌘K / Ctrl K.
- Every heading has an anchor link; "On this page" highlights the current section.
- Touch targets ≥ 44px; visible focus rings (2px accent outline, 2px offset).
- Respect `prefers-reduced-motion`; no animations beyond simple transitions.
