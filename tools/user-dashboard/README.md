# The page of the user dashboard

React, [shadcn/ui](https://ui.shadcn.com) components (`src/components/ui`), TanStack Table and Tailwind. It is what `betterAuth(auth, { dashboard: true })` serves.

```bash
bun run build:ui   # from the repository root, after a change here
```

That writes `app.js`, `style.css` and `THIRD-PARTY-LICENSES.md` into `plugins/better-auth`. Commit them with the change: apps get the finished files and never build a frontend. A test of the plugin fails when they are older than this folder.

- `src/pages`: one file for each screen. `users.jsx` holds the table.
- `src/components/pieces.jsx`: icons, dialogs, messages, page numbers and other shared parts.
- `src/style.css`: the colours, light and dark, and the layout.
- `build-page.ts` also writes the font, Inter, next to the built files as base64 text. The version in the address in `style.css` is the package's: change both together.
- Sizes: text is 11, 12, 13 or 14 px in rows and controls, with line heights and icons in whole, even pixels. Anything else puts text off the middle of a button.
- The versions in `package.json` are exact and at least 14 days old, because their code ships inside the plugin.
- The page allows no inline styles or scripts without its nonce (`src/lib/nonce.ts`), and it loads nothing from another origin.
