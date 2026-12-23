# @temenosjs/devtools

Development-only env editor for Temenos: `tmn env` and a page served by `tmn dev`. It never becomes part of your app.

```bash
bunx temenos add devtools --yes
```

`tmn add devtools` adds it to `devDependencies` and to `tools` in `temenos.config.ts` (never to `src/`), and makes sure git ignores `.env.local`.

- `tmn env`: every variable of the app and its plugins, with owner, type, value (secrets masked), source and status; `--json` never includes a secret's value.
- `tmn env set KEY=VALUE`, `tmn env set KEY` (reads the value without echo), `tmn env unset KEY`: checked by the app's own schema, written only to the gitignored `.env.local` with mode `0600`; a running `tmn dev` restarts the app.
- Under `tmn dev`: a page to see what is missing, change values and save several at once, on `127.0.0.1` behind a random URL token, with `Host` and `Origin` checks. Port 4400, `TMN_DEVTOOLS_PORT`, or `tools: [['@temenosjs/devtools', { port: 4500 }]]`.
- Refuses to run in production, CI and containers (`TMN_DEVTOOLS_ALLOW_CONTAINER=1` for a development container you trust).

See the [env editor guide](https://temenosjs.github.io/temenos/guides/devtools).
