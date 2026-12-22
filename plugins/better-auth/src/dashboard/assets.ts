/// <reference path="./ui.d.ts" />
import { NotFoundException } from 'temenos'
import script from './ui/app.js' with { type: 'text' }
import styles from './ui/style.css' with { type: 'text' }
import hooks from './ui/vendor/hooks.js' with { type: 'text' }
import htm from './ui/vendor/htm.js' with { type: 'text' }
import preact from './ui/vendor/preact.js' with { type: 'text' }

// Text in the bundle, so they are there in `tmn build` and in a compiled binary too.
const FILES: Record<string, { body: string; type: string }> = {
  'app.js': { body: script as unknown as string, type: 'text/javascript' },
  'style.css': { body: styles as unknown as string, type: 'text/css' },
  'hooks.js': { body: hooks as unknown as string, type: 'text/javascript' },
  'htm.js': { body: htm as unknown as string, type: 'text/javascript' },
  'preact.js': { body: preact as unknown as string, type: 'text/javascript' },
}

const VERSION = Bun.hash(
  Object.values(FILES)
    .map((f) => f.body)
    .join('\0'),
).toString(36)

export function asset(name: string): Response {
  const file = Object.hasOwn(FILES, name) ? FILES[name] : undefined
  if (!file) throw new NotFoundException()
  return new Response(file.body, {
    headers: {
      'content-type': `${file.type}; charset=utf-8`,
      // the page names the version, so a new release is a new address
      'cache-control': 'public, max-age=31536000, immutable',
    },
  })
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The page: no request leaves the app's own origin, and only these files may run. */
export function page({ prefix, title }: { prefix: string; title: string }): Response {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')
  const at = (name: string) => `${prefix}/assets/${name}?v=${VERSION}`
  const imports = {
    preact: at('preact.js'),
    'preact/hooks': at('hooks.js'),
    htm: at('htm.js'),
  }
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="data:,">
<script nonce="${nonce}">
(() => {
  let theme
  try { theme = localStorage.getItem('temenos-theme') } catch {}
  if (theme !== 'light' && theme !== 'dark') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  document.documentElement.dataset.theme = theme
})()
</script>
<link rel="stylesheet" href="${at('style.css')}">
<script type="importmap" nonce="${nonce}">${JSON.stringify({ imports }).replaceAll('<', '\\u003c')}</script>
<script type="module" nonce="${nonce}" src="${at('app.js')}"></script>
</head>
<body data-prefix="${escapeHtml(prefix)}">
<div id="root"></div>
<noscript>This page needs JavaScript.</noscript>
</body>
</html>
`
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'same-origin',
      'content-security-policy': [
        "default-src 'none'",
        `script-src 'self' 'nonce-${nonce}'`,
        "style-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    },
  })
}
