# The page of the job dashboard

What `jobsDashboard()` serves. It has the look of the user dashboard and uses its components, from [`tools/user-dashboard/src`](../user-dashboard): `components`, `lib` and `style.css`.

```bash
bun run build:ui   # from the repository root, after a change here or in those components
```

That builds all the pages. This one goes to `plugins/jobs-dashboard/src/ui`, with `THIRD-PARTY-LICENSES.md` next to it. Commit the result with the change: apps get the finished files and never build a frontend. A test of the plugin fails when they are older than the source.

- `src/pages`: one file for each screen.
- `src/lib/live.js`: loading, and loading again every 10 seconds unless someone is in the middle of something.
- `src/style.css`: only what this page adds to the shared styles.
- Keep the versions in `package.json` equal to those of `tools/user-dashboard`, or the page carries two copies.
