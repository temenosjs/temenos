# Docs site design

Build the docs site to this design. The visual reference is the "Temenos docs website design"
canvas (https://claude.ai/artifact/CCTQpzGnVccqG6Uv1tFbPb): docs home, guide page (light + dark),
phone. The home, plugin and reference layouts below were redesigned on 2026-12-13, and the logo,
fonts, tokens and home page again on 2026-12-14, at the owner's request; they go beyond the canvas.
Where they differ, this file wins. Implement it on top of the chosen site generator's theme by overriding its tokens and a
few components; don't fork the whole theme.

## Look in one line

Clean white pages (near-black in dark mode), one electric Aegean blue accent, dark code panels.
Modern and readable. Gradients only on the home page: soft glows behind the hero and the band, and
the hero's second line (accent to cyan). No emoji, no decorative illustrations; small line icons on
the home feature cards are fine.

## Tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | `#FFFFFF` | `#0A0C10` | page |
| `panel` | `#F5F6F9` | `#12151C` | table headers, inline code, install box |
| `text` | `#0A0C10` | `#EEF0F5` | body, headings |
| `muted` | `#545B6B` (`#454C5B` on home) | `#A3AAB8` | secondary text, lead, nav |
| `border` | `#E7E9EF` | `#222733` | lines, cards |
| `accent` | `#2952F5` (hover `#1B3FC9`) | `#7C9CFF` (hover `#A5BCFF`) | links, primary button, active nav |
| `accent-2` | `#0EA5C6` | `#5EE0F5` | second stop of the hero gradient only |
| `accent-bg` | `#EEF2FF` | `#151D3D` | active nav item, chips |
| `warn-bg` / `warn-border` | `#FFF8EA` / `#F0D9A8` | `#2A2110` / `#5C4515` | Warning callout |
| `code-bg` | `#0B0E14` | `#0E1118` | code blocks (dark in both themes) |
| code syntax | keyword `#8DB4FF`, function `#9FE3B9`, string `#E8B96A`, number `#F2A2A2`, comment `#8A93A6`, text `#E6E8EE`, chrome `#A9B0BF`, divider `#262B36` | | |

All text pairs meet WCAG AA (4.5:1). Keep it that way when adding colors.

## Type

- Body and UI: **Inter** (`@fontsource-variable/inter`), 15.5px, line-height 1.75.
- Headings, the wordmark and home display type: **Bricolage Grotesque**
  (`@fontsource-variable/bricolage-grotesque`), weight 600-700, letter-spacing -0.02 to -0.045em.
- Code: **JetBrains Mono** (`@fontsource-variable/jetbrains-mono`), 13px, ligatures off so code
  reads as typed.
- Scale (desktop): home H1 up to 68px · home H2 up to 42px · page H1 38px · H2 26px · H3 19px ·
  lead 18px (muted) · sidebar and header links 13px · metadata 11-12px.
- Eyebrows/section labels: 12px, 650, uppercase, letter-spacing 0.12em, with a short bar before.

## Tailwind

Tailwind v4 (`@tailwindcss/vite`) styles the site's own Vue components (`theme/tailwind.css`). It
loads the theme tokens and utilities only, with no preflight, so VitePress's Markdown styles stay
intact. Utilities are `important`, because VitePress's CSS is unlayered and would otherwise win.
Token names: `page`, `panel`, `ink`, `muted`, `line`, `brand`, `brand-soft`, `brand-2`, `code`, and
fonts `sans`, `display`, `mono` (they read the `--t-*`
variables, so light and dark follow the page). VitePress's own markup (sidebar, search, Markdown,
code blocks) stays in the small `theme/*.css` files.

The site opens in dark mode (`appearance: 'dark'`); the toggle still switches.

## Logo

From the owner's sketch (2026-12-14): a slanted T joined with an M. A horizontal bar (the T's top)
over an M whose first leg leans like the T's stem; the M is one stroke in ink and its last leg is in
the accent. Round caps and joins on a 48 grid. Files: `docs/public/logo.svg` (light), `logo-dark.svg`
(dark), `favicon.svg` (the mark, white on a near-black rounded tile). The wordmark is the site title
"temenos", lowercase, in Bricolage Grotesque 650.

## Layout

- Header: 64px, frosted (the page shows through, blurred), one hairline. Logo left; then links
  Docs / Reference / Plugins (accent underline on the current one) · search field (⌘K) · version
  pill · theme toggle · GitHub.
- Sidebar: page colour with a hairline edge. A long guide title gets a short sidebar name in
  `SIDEBAR_LABELS` (`docs/.vitepress/guides.ts`); keep every label on one line. Guide groups collapse; "Get started" and the group of
  the current page are open. Active item = accent bar, accent text on accent-bg.
- Docs pages: three columns — left nav (max 280px), content (max 880px), "On this page" (max
  260px). Below ~1100px the right column hides; on phones the left nav becomes a menu button.
- Search: a rounded dialog over a blurred backdrop; each result shows its page and heading; guides
  rank above the generated API pages.
- Home: max width 1320px, sections 88px apart. In order: a two-column hero over a faint grid and
  soft glows (pill linking to Philosophy, display headline, lead, two buttons, install box, facts
  counted from the plugin catalog; on the right, one module's four files in a dark window); "Start
  here", four numbered steps (Installation, Your first API, Project structure, Build with AI); the
  request explorer; feature cards with line icons (two wide, one narrow, alternating); providers
  by contract; one rounded dark "Get started" band with the mark large and faint behind it. Below
  1100px the hero stacks and centres.
- Plugins: every plugin wears a tile, two letters on a gradient in its contract's hue (`hue` in
  `theme/contracts.ts`), in the sidebar, the catalog and its page. The sidebar lists plugins by
  their short names under their contract ("Data", not "Database"; the contract id stays
  `Database`). The catalog is a doc page with that sidebar: a hero panel (headline, lead, a large
  search, sort, one coloured chip per contract), then a section per contract with three cards a row
  (tile, name, package, tag, summary, copy-the-command chip, "+" to add to the stack), and a
  frosted tray at the bottom with the `tmn add` commands for what was picked (one plugin per
  contract; needs are added).
- Plugin page: under the lead, one card with a top stripe in the contract's hue: the tile and the
  add command, contract, package, environment variables, links to API and source, and the other
  providers of the contract.
- Reference pages: CLI opens with an index of commands; long tables have a filter field; API pages
  show the kind ("Function") as a badge over a monospace name, and lists of names as a grid.

## Components

- **Code block**: dark panel, radius 12px, header bar with file path (left) and copy button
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
- **Feature cards** on home: 1px border, radius 16px, a line icon in a small tile, monospace API
  hint, title, a link to the guide; lift 2px and turn the border accent on hover.
- **Request explorer** on home: pick a request; five columns (rate limit, login, role, validation,
  your rule) show where it stops, over the real request and response. The answers are replayed by
  `docs/snippets/tutorial/home.test.ts`; never write one by hand.

## Behavior

- Dark by default (`appearance: 'dark'`); the toggle switches; code blocks stay dark in both.
- Search opens with ⌘K / Ctrl K.
- Every heading has an anchor link; "On this page" highlights the current section.
- Touch targets ≥ 44px; visible focus rings (2px accent outline, 2px offset).
- Respect `prefers-reduced-motion`; no animations beyond simple transitions.
