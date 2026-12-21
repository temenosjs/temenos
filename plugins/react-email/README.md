# @temenosjs/react-email

React Email for Temenos: a preview of every mail template in `tmn dev`, and `tmn mail` to list or render them. It never becomes part of your app.

```bash
bunx temenos add react-email --yes
```

`tmn add react-email` adds `react-email`, `react` and `react-dom` to your app (your templates use them), turns on JSX in `tsconfig.json`, and adds this package to `devDependencies` and to `tools` in `temenos.config.ts` (never to `src/`).

- Under `tmn dev`: a page on `127.0.0.1:4410` listing every `mailTemplate()` exported from `src/**/*.mail.tsx`, shown as desktop, mobile, plain text or HTML with its subject. Props come from the schema (`examples`, then `default`, then a placeholder) and can be edited beside the preview. Saving a file refreshes the page.
- `tmn mail` lists the templates; `tmn mail render <name> [--props '<json>'] [--text] [--json]` prints one rendered.
- Renders with `renderMail` from `temenos`, exactly as `mail.send` does, in a fresh process each time. The mail is shown in a sandboxed frame that can run no script.
- Options in `temenos.config.ts`: `tools: [['@temenosjs/react-email', { port: 4500, files: ['emails/**/*.tsx'], preview: false }]]`. `TMN_MAIL_PORT` sets the port too.

See [Email](https://temenosjs.github.io/temenos/guides/mail#preview).
