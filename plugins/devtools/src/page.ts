/// <reference path="./ui.d.ts" />
import script from './ui/app.js' with { type: 'text' }
import interLatin from './ui/inter-latin.txt' with { type: 'text' }
import interLatinExt from './ui/inter-latin-ext.txt' with { type: 'text' }
import styles from './ui/style.css' with { type: 'text' }

// Built from tools/env-editor. Text in the bundle, so the page needs no file next to it.
const FILES: Record<string, { body: string | Buffer<ArrayBuffer>; type: string }> = {
  'app.js': { body: script as unknown as string, type: 'text/javascript; charset=utf-8' },
  'style.css': { body: styles as unknown as string, type: 'text/css; charset=utf-8' },
  'inter-latin.woff2': { body: Buffer.from(interLatin, 'base64'), type: 'font/woff2' },
  'inter-latin-ext.woff2': { body: Buffer.from(interLatinExt, 'base64'), type: 'font/woff2' },
}

/** One of the page's files, if there is one of that name. */
export const asset = (name: string) => (Object.hasOwn(FILES, name) ? FILES[name] : undefined)

/** Only the page's own files may run, and it reaches nothing but its own server. */
export const policy = (nonce: string) =>
  [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    // dialogs and lists add a style element that locks scrolling
    `style-src 'self' 'nonce-${nonce}'`,
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')

/** The env editor's page. `prefix` is the path with the token, made of base64url letters. */
export function page(prefix: string, nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Environment</title>
<link rel="icon" href="data:,">
<script nonce="${nonce}">
(() => {
  let theme
  try { theme = localStorage.getItem('temenos-theme') } catch {}
  if (theme !== 'light' && theme !== 'dark') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  document.documentElement.dataset.theme = theme
})()
</script>
<link rel="stylesheet" href="${prefix}/assets/style.css">
<script type="module" nonce="${nonce}" src="${prefix}/assets/app.js"></script>
</head>
<body data-prefix="${prefix}">
<div id="root"></div>
<noscript>This page needs JavaScript. In the terminal, use tmn env.</noscript>
</body>
</html>
`
}
