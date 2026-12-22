import { createECDH } from 'node:crypto'
import { fromBase64Url, toBase64Url } from './encrypt'

/** The key pair that identifies your server to the push services. */
export interface VapidKeys {
  /** Given to browsers when they subscribe. */
  publicKey: string
  /** Signs what you send. Keep it secret, and keep it: a new pair ends every subscription. */
  privateKey: string
}

/** Makes a new pair of VAPID keys, as `bunx @temenosjs/web-push` prints them. */
export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  // a private key can come out shorter: its leading zeros are part of it
  const secret = Buffer.alloc(32)
  const key = ecdh.getPrivateKey()
  key.copy(secret, 32 - key.length)
  return { publicKey: toBase64Url(ecdh.getPublicKey()), privateKey: toBase64Url(secret) }
}

/** Throws when the keys are not a pair, which push services would only answer with a bare 403. */
export function checkVapidKeys({ publicKey, privateKey }: VapidKeys): void {
  const secret = fromBase64Url(privateKey)
  let matches = false
  if (secret.length === 32) {
    try {
      const ecdh = createECDH('prime256v1')
      ecdh.setPrivateKey(secret)
      matches = ecdh.getPublicKey().equals(fromBase64Url(publicKey))
    } catch {}
  }
  if (!matches) {
    throw new Error(
      'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not a pair of keys that belong together. Make one with: bunx @temenosjs/web-push',
    )
  }
}

/** The services refuse a token that lives longer than 24 hours. */
const LIFETIME_S = 12 * 60 * 60

/** Makes the `Authorization` header of a push (RFC 8292), one token per service, reused for hours. */
export function vapidAuthorization(keys: VapidKeys, subject: string) {
  const point = fromBase64Url(keys.publicKey)
  const signer = crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(point.subarray(1, 33)),
      y: toBase64Url(point.subarray(33, 65)),
      d: keys.privateKey,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const tokens = new Map<string, { header: string; until: number }>()
  return async (endpoint: string): Promise<string> => {
    const audience = new URL(endpoint).origin
    const now = Math.floor(Date.now() / 1000)
    const known = tokens.get(audience)
    if (known && known.until > now) return known.header
    const part = (value: object) => toBase64Url(Buffer.from(JSON.stringify(value)))
    const input = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: audience, exp: now + LIFETIME_S, sub: subject })}`
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      await signer,
      new TextEncoder().encode(input),
    )
    const header = `vapid t=${input}.${toBase64Url(new Uint8Array(signature))}, k=${keys.publicKey}`
    tokens.set(audience, { header, until: now + LIFETIME_S - 60 * 60 })
    return header
  }
}
