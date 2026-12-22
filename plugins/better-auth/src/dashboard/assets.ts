/// <reference path="./ui.d.ts" />
import { NotFoundException } from 'temenos'
import script from './ui/app.js' with { type: 'text' }
import interLatin from './ui/inter-latin.txt' with { type: 'text' }
import interLatinExt from './ui/inter-latin-ext.txt' with { type: 'text' }
import styles from './ui/style.css' with { type: 'text' }

// Built from tools/user-dashboard. Text in the bundle, so they are there in `tmn build` and in a compiled binary too.
const FILES: Record<string, { body: string; type: string }> = {
  'app.js': { body: script as unknown as string, type: 'text/javascript' },
  'style.css': { body: styles as unknown as string, type: 'text/css' },
}

// base64 of the font files, which are compressed already
const FONTS: Record<string, string> = {
  'inter-latin.woff2': interLatin,
  'inter-latin-ext.woff2': interLatinExt,
}
/** As style.css asks for it, so the browser uses the one that was loaded early. */
const FONT = /inter-latin\.woff2\?v=[\d.]+/.exec(styles as unknown as string)?.[0]

const VERSION = Bun.hash(
  Object.values(FILES)
    .map((f) => f.body)
    .join('\0'),
).toString(36)

const CACHE = 'public, max-age=31536000, immutable'
const zipped = new Map<string, Uint8Array<ArrayBuffer>>()

/** One of the page's files, compressed for a browser that takes it. */
export function asset(name: string, encodings: string | null): Response {
  if (Object.hasOwn(FONTS, name))
    return new Response(Buffer.from(FONTS[name] as string, 'base64'), {
      headers: {
        'content-type': 'font/woff2',
        'cache-control': CACHE,
      },
    })
  const file = Object.hasOwn(FILES, name) ? FILES[name] : undefined
  if (!file) throw new NotFoundException()
  let body: string | Uint8Array<ArrayBuffer> = file.body
  if (encodings?.includes('gzip')) {
    body = zipped.get(name) ?? Bun.gzipSync(file.body)
    zipped.set(name, body)
  }
  return new Response(body, {
    headers: {
      'content-type': `${file.type}; charset=utf-8`,
      ...(typeof body !== 'string' && { 'content-encoding': 'gzip' }),
      vary: 'accept-encoding',
      // the page names the version, so a new release is a new address
      'cache-control': CACHE,
    },
  })
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The page: no request leaves the app's own origin, and only these files may run. */
export function page({ prefix, title }: { prefix: string; title: string }): Response {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')
  const at = (name: string) => `${prefix}/assets/${name}?v=${VERSION}`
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
<link rel="preload" as="font" type="font/woff2" crossorigin href="${prefix}/assets/${FONT}">
<link rel="stylesheet" href="${at('style.css')}">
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
        // menus and dialogs add a style element that locks scrolling
        `style-src 'self' 'nonce-${nonce}'`,
        "font-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    },
  })
}
