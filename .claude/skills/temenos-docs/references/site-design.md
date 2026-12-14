# Docs site design

Build the docs site to this design. The visual reference is the "Temenos docs website design"
canvas (https://claude.ai/artifact/CCTQpzGnVccqG6Uv1tFbPb): docs home, guide page (light + dark),
phone. The home, plugin and reference layouts below were redesigned on 2026-12-13 at the owner's
request and go beyond the canvas; where they differ, this file wins. Implement it on top of the chosen site generator's theme by overriding its tokens and a
few components; don't fork the whole theme.

## Look in one line

Clean white "marble" pages, near-black ink, one strong Aegean blue accent, dark code panels.
Architectural, calm, readable. No gradients, no emoji, no decorative illustrations.

## Tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | `#FFFFFF` | `#0E1116` | page |
| `panel` | `#F4F5F8` | `#161A22` | table headers, response headers, install box |
| `text` | `#0E1116` | `#E6E8EE` | body, headings |
| `muted` | `#4A5161` (`#3B4250` on home) | `#A9B0BF` | secondary text, nav |
| `border` | `#E6E8EE` (inputs `#D5D9E2`) | `#262B36` | lines, cards |
| `accent` | `#1B4DDB` (hover `#123A9E`) | `#6F96FF` / text `#9DB8FF` | links, primary button, active nav |
| `accent-bg` | `#EDF2FF` | `#16224A` | active nav item, eyebrow chips |
| `warn-bg` / `warn-border` | `#FFF8EA` / `#F0D9A8` | `#2A2110` / `#5C4515` | Warning callout |
| `code-bg` | `#0E1116` (both themes) | | code blocks |
| code syntax | keyword `#8DB4FF`, function `#9FE3B9`, string `#E8B96A`, number `#F2A2A2`, comment `#8A93A6`, text `#E6E8EE`, chrome `#A9B0BF`, divider `#262B36` | | |

All text pairs meet WCAG AA (4.5:1). Keep it that way when adding colors.

## Type

- One family: **Geist Sans** (self-hosted, `@fontsource-variable/geist`) for headings, body, UI and
  buttons. Code: **Geist Mono** (`@fontsource-variable/geist-mono`).
- Weights 400, 500, 600. Headings are 600, with letter-spacing -0.02 to -0.035em and line-height
  1.06-1.3. Use 700 only for small uppercase labels, if at all.
- Scale (desktop): home H1 up to 56px · page H1 32px · H2 26px · H3 20px · body 15px (line-height
  1.7) · lead 16px · sidebar and header links 13px · code 13px · metadata 11-12px.
- Eyebrows/section labels: 11-12px, 600, uppercase, letter-spacing 0.08em.
- Compact is the goal: no oversized type, 60px header, 64px between home sections.

## Tailwind

Tailwind v4 (`@tailwindcss/vite`) styles the site's own Vue components (`theme/tailwind.css`). It
loads the theme tokens and utilities only, with no preflight, so VitePress's Markdown styles stay
intact. Utilities are `important`, because VitePress's CSS is unlayered and would otherwise win.
Token names: `page`, `panel`, `ink`, `muted`, `line`, `brand`, `brand-soft` (they read the `--t-*`
variables, so light and dark follow the page). VitePress's own markup (sidebar, search, Markdown,
code blocks) stays in the small `theme/*.css` files.

The site opens in dark mode (`appearance: 'dark'`); the toggle still switches.

## Logo

A rounded square outline (ink) holding three vertical bars (accent) — the walled precinct with
columns — beside the lowercase wordmark "temenos" in Geist 600. Mark works alone as the favicon.

## Layout

- Header: 60px, frosted (the page shows through, blurred), one hairline. Logo left; then links
  Docs / Reference / Plugins (accent underline on the current one) · search field (⌘K) · version
  pill · theme toggle · GitHub.
- Sidebar: page colour with a hairline edge. A long guide title gets a short sidebar name in
  `SIDEBAR_LABELS` (`docs/.vitepress/guides.ts`); keep every label on one line. Guide groups collapse; "Get started" and the group of
  the current page are open. Active item = accent bar, accent text on accent-bg.
- Docs pages: three columns — left nav (max 280px), content (max 880px), "On this page" (max
  260px). Below ~1100px the right column hides; on phones the left nav becomes a menu button.
- Search: a rounded dialog over a blurred backdrop; each result shows its page and heading; guides
  rank above the generated API pages.
- Home: max width 1240px, hairline "precinct walls" left and right with a small corner stone where
  a section starts; sections 64px apart. In order: centred pitch (display type in Geist, up to 56px)
  with install box and two buttons; one module's four files in a dark window; the request
  explorer; feature cards (two wide, one narrow, alternating); providers by contract; one dark
  "Get started" band.
- Plugins: a catalog, not a table — headline, search, one filter chip per contract, a row per
  contract with a card per plugin, and a tray at the bottom with the `tmn add` commands for what
  was picked (one plugin per contract; needs are added).
- Plugin page: under the lead, one panel with the add command, contract, package, environment
  variables, links to API and source, and the other providers of the contract.
- Reference pages: CLI opens with an index of commands; long tables have a filter field; API pages
  show the kind ("Function") as a badge over a monospace name, and lists of names as a grid.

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
- **Feature cards** on home: 1px border, radius 12px, monospace API hint above the title, a link to
  the guide.
- **Request explorer** on home: pick a request; five columns (rate limit, login, role, validation,
  your rule) show where it stops, over the real request and response. The answers are replayed by
  `docs/snippets/tutorial/home.test.ts`; never write one by hand.

## Behavior

- Light by default; dark follows the system with a toggle; code blocks stay dark in both.
- Search opens with ⌘K / Ctrl K.
- Every heading has an anchor link; "On this page" highlights the current section.
- Touch targets ≥ 44px; visible focus rings (2px accent outline, 2px offset).
- Respect `prefers-reduced-motion`; no animations beyond simple transitions.
