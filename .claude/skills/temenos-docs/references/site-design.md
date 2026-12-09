# Docs site design

Build the docs site to this design. The visual reference is the "Temenos docs website design"
canvas (https://claude.ai/artifact/CCTQpzGnVccqG6Uv1tFbPb): docs home, guide page (light + dark),
phone. Implement it on top of the chosen site generator's theme by overriding its tokens and a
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
| `accent-bg` | `#EDF2FF` | `#16224A` | active nav item, "Coming from NestJS" callout, eyebrow chips |
| `warn-bg` / `warn-border` | `#FFF8EA` / `#F0D9A8` | `#2A2110` / `#5C4515` | Warning callout |
| `code-bg` | `#0E1116` (both themes) | | code blocks |
| code syntax | keyword `#8DB4FF`, function `#9FE3B9`, string `#E8B96A`, number `#F2A2A2`, comment `#8A93A6`, text `#E6E8EE`, chrome `#A9B0BF`, divider `#262B36` | | |

All text pairs meet WCAG AA (4.5:1). Keep it that way when adding colors.

## Type

- Headings: **Archivo** 700–800, letter-spacing −0.02 to −0.035em, line-height ~1.05–1.1.
- Body/UI: **Inter** 400/500/600; body 16px, line-height 1.65–1.7; lead paragraphs 18px.
- Code: **JetBrains Mono** 400/500; 14px in pages (13px in tight cards, 12–12.5px on phones).
- Scale (desktop): home H1 64px · page H1 46px · H2 27px · H3 21px · body 16 · small 13–14.
  Phone: H1 34px · H2 22px · body 16.
- Eyebrows/section labels: 12–13px, 600–700, uppercase, letter-spacing 0.08–0.1em.

## Logo

A rounded square outline (ink) holding three vertical bars (accent) — the walled precinct with
columns — beside the lowercase wordmark "temenos" in Archivo 800. Mark works alone as the favicon.

## Layout

- Header: logo · Docs / Reference / Plugins / Coming from NestJS · search (⌘K) · version pill ·
  theme toggle · GitHub. Height ~72px, bottom border.
- Docs pages: three columns — left nav (max 280px, grouped, active item = accent text on
  accent-bg), content (max 880px), "On this page" (max 260px). Below ~1100px the right column
  hides; on phones the left nav becomes a menu button and "On this page" becomes a dropdown bar
  under the header.
- Home: max content width 1240px; sections separated by generous space (88px) and occasional
  full-width bands (panel color, or one dark band for "Coming from NestJS").

## Components

- **Code block**: dark panel, radius 10px, header bar with file path (left) and copy button
  (44px target, right); tabs when showing a module's 4 files.
- **Response block** (unique to these docs): light panel header "Response · 409 Conflict" over
  the JSON. Every guide that shows a request shows its response.
- **Callouts**: "Coming from NestJS" (accent-bg, accent title), "Note" (panel), "Warning"
  (warn colors). Title line bold 14px, body 15px. No left-border stripe style.
- **Page meta chips** under the lead: "Since x.y", "Copy page for AI" (copies the page as
  markdown), "Edit on GitHub".
- **Tables**: real `<table>`, panel header row, 1px row lines, radius 10px, monospace for codes.
- **Prev / Next** cards at the end of every guide.
- **Install box** on home: monospace command with copy button.
- **Feature cards** on home: 1px border, radius 12px, monospace API hint above the title.

## Behavior

- Light by default; dark follows the system with a toggle; code blocks stay dark in both.
- Search opens with ⌘K / Ctrl K.
- Every heading has an anchor link; "On this page" highlights the current section.
- Touch targets ≥ 44px; visible focus rings (2px accent outline, 2px offset).
- Respect `prefers-reduced-motion`; no animations beyond simple transitions.
