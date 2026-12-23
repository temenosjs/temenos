import { type KeyObject, verify, X509Certificate } from 'node:crypto'

/** Certificates by address. PayPal has a few and changes them rarely. */
const keys = new Map<string, Promise<KeyObject | undefined>>()
const MAX_KEYS = 20

/**
 * The address comes from the request, so it is followed only to where PayPal keeps its certificates:
 * anything else would let a caller sign with a certificate of their own.
 */
function certificateUrl(value: string | null): string | undefined {
  if (!value || !URL.canParse(value)) return undefined
  const url = new URL(value)
  const trusted =
    url.protocol === 'https:' &&
    url.port === '' &&
    (url.hostname === 'api.paypal.com' || url.hostname === 'api.sandbox.paypal.com') &&
    /^\/v1\/notifications\/certs\/[A-Za-z0-9_-]+$/.test(url.pathname)
  return trusted ? `${url.origin}${url.pathname}` : undefined
}

async function download(url: string): Promise<KeyObject | undefined> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
  if (response.status === 404) return undefined // no such certificate: a made-up address
  if (!response.ok) throw new Error(`PayPal answered ${response.status} for its certificate`)
  return new X509Certificate(await response.text()).publicKey
}

function keyAt(url: string): Promise<KeyObject | undefined> {
  let key = keys.get(url)
  if (!key) {
    key = download(url)
    const oldest = keys.size >= MAX_KEYS ? keys.keys().next().value : undefined
    if (oldest !== undefined) keys.delete(oldest)
    keys.set(url, key)
    // a failure is tried again on the next delivery
    key.then(
      (found) => found ?? keys.delete(url),
      () => keys.delete(url),
    )
  }
  return key
}

/**
 * Checks PayPal's signature: RSA over `transmission id | time | webhook id | crc32 of the body`.
 * Resolves to the transmission id, or `undefined` when it is not PayPal's for one of `webhookIds`.
 */
export async function verifyPaypal(
  headers: Headers,
  body: Uint8Array,
  webhookIds: readonly string[],
): Promise<string | undefined> {
  const id = headers.get('paypal-transmission-id')
  const time = headers.get('paypal-transmission-time')
  const signature = headers.get('paypal-transmission-sig')
  const url = certificateUrl(headers.get('paypal-cert-url'))
  const algorithm = headers.get('paypal-auth-algo') ?? 'SHA256withRSA'
  if (!id || !time || !signature || !url || algorithm !== 'SHA256withRSA') return undefined
  const key = await keyAt(url)
  if (!key) return undefined
  const sum = Bun.hash.crc32(body)
  const given = Buffer.from(signature, 'base64')
  const genuine = webhookIds.some((webhookId) =>
    verify('sha256', Buffer.from(`${id}|${time}|${webhookId}|${sum}`), key, given),
  )
  return genuine ? id : undefined
}
