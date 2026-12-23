# The page of the env editor

What `@temenosjs/devtools` serves while `tmn dev` runs. It has the look of the user dashboard and uses its components, from [`tools/user-dashboard/src`](../user-dashboard): `components`, `lib` and `style.css`.

```bash
bun run build:ui   # from the repository root, after a change here or in those components
```

That builds the pages of all the dashboards too. This one goes to `plugins/devtools/src/ui`, with `THIRD-PARTY-LICENSES.md` next to it. Commit the result with the change: apps get the finished files and never build a frontend. A test of the plugin fails when they are older than the source.

- `src/app.jsx`: the frame, the lists and saving.
- `src/variable.jsx`: one variable, its input and what the schema says about it.
- `src/style.css`: only what this page adds to the shared styles.
- Keep the versions in `package.json` equal to those of `tools/user-dashboard`, or the page carries two copies.
