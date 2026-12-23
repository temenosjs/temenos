/** What the page needs to know. */
export interface PageOptions {
  clientToken: string
  sandbox: boolean
  transactionId: string
  /** Where the customer goes after paying, and when they close the checkout. */
  successUrl?: string
  cancelUrl?: string
}

/** JSON that is safe inside a script element. */
const json = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c')

/**
 * Paddle has no page of its own for a payment: it opens on a page of the seller's site that loads
 * Paddle.js. This is that page.
 */
export function checkoutPage(options: PageOptions): Response {
  const nonce = crypto.randomUUID()
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Checkout</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.5 system-ui, sans-serif; color-scheme: light dark; }
</style>
<script nonce="${nonce}" src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
</head>
<body>
<p id="status">Opening the checkout…</p>
<noscript>This page needs JavaScript.</noscript>
<script nonce="${nonce}">
(() => {
  const options = ${json(options)}
  const status = document.getElementById('status')
  if (typeof Paddle === 'undefined') {
    status.textContent = 'The checkout could not be loaded. Please try again.'
    return
  }
  let paid = false
  if (options.sandbox) Paddle.Environment.set('sandbox')
  Paddle.Initialize({
    token: options.clientToken,
    eventCallback(event) {
      if (event.name === 'checkout.loaded') status.textContent = ''
      if (event.name === 'checkout.completed') {
        paid = true
        status.textContent = 'Thank you. Your payment went through.'
      }
      if (event.name === 'checkout.closed' && !paid && options.cancelUrl) location.replace(options.cancelUrl)
    },
  })
  Paddle.Checkout.open({
    transactionId: options.transactionId,
    ...(options.successUrl && { settings: { successUrl: options.successUrl } }),
  })
})()
</script>
</body>
</html>
`
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // Paddle checks which site the checkout was opened on
      'referrer-policy': 'strict-origin-when-cross-origin',
      'content-security-policy': [
        "default-src 'none'",
        `script-src 'nonce-${nonce}' https://*.paddle.com https://*.profitwell.com`,
        // Paddle.js styles the frame it opens
        "style-src 'unsafe-inline' https://*.paddle.com",
        'img-src data: https://*.paddle.com',
        'connect-src https://*.paddle.com https://*.profitwell.com',
        'frame-src https://*.paddle.com',
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    },
  })
}
