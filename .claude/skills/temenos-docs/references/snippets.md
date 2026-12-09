# Tested code samples

No code appears in the docs unless it typechecks against the current source, and runs if it is
runnable. This is what keeps docs (and `llms.txt`, and AI agents using it) correct.

## Layout

```
docs/
  snippets/
    errors/basic.ts             a complete, importable example
    errors/basic.test.ts        runs it (testApp) and asserts the shown response
    routes/options.ts
    ...
  tsconfig.json                 paths map `temenos` → packages/temenos/src (source, not dist)
```

## Rules

- Snippets import from the public entry points only (`temenos`, `temenos/schemas`, …).
- Pages include snippets by reference, not by copy, using the site generator's include feature
  (verify syntax), optionally with region markers:
  ```ts
  // #region usage
  throw LoanError.OVERDUE_LOANS()
  // #endregion usage
  ```
- When a page shows a response body, the snippet's test asserts exactly that body (normalize
  `requestId`).
- CLI output shown in docs comes from running the command in a temp project in CI and comparing
  (or regenerating) the stored output.
- TSDoc `@example` blocks are extracted and typechecked as snippets too.

## CI

- `bun run docs:typecheck` — all snippets
- `bun run docs:test` — runnable snippets (Postgres/Redis available)
- `bun run docs:build` — fails on broken links or missing includes
