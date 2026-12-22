import { createCipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'

/** The keys of a browser's push subscription, as `subscription.toJSON().keys` gives them. */
export interface SubscriptionKeys {
  readonly p256dh: string
  readonly auth: string
}

export const fromBase64Url = (text: string): Buffer => Buffer.from(text, 'base64url')
export const toBase64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')

/** The largest message a push service has to accept is 4096 bytes, headers and padding included. */
const MAX_BODY = 4096
/** 86 bytes of header, 1 of padding delimiter, 16 of authentication tag. */
export const MAX_PAYLOAD = MAX_BODY - 86 - 1 - 16

/** Whether these are a P-256 public key and a 16-byte secret. */
export function validKeys(keys: SubscriptionKeys): boolean {
  const key = fromBase64Url(keys.p256dh)
  return key.length === 65 && key[0] === 4 && fromBase64Url(keys.auth).length === 16
}

const hkdf = (salt: Uint8Array, secret: Uint8Array, info: Uint8Array | string, length: number) =>
  Buffer.from(hkdfSync('sha256', secret, salt, info, length))

/**
 * Encrypts a message for one browser (RFC 8291, content coding `aes128gcm` of RFC 8188), in a single
 * record. The push service that carries it cannot read it. `fixed` is for the RFC's own example.
 */
export function encrypt(
  payload: Uint8Array,
  keys: SubscriptionKeys,
  fixed?: { salt: Uint8Array; privateKey: Uint8Array },
): Uint8Array {
  const browser = fromBase64Url(keys.p256dh)
  const ecdh = createECDH('prime256v1')
  if (fixed) ecdh.setPrivateKey(fixed.privateKey)
  else ecdh.generateKeys()
  const ours = ecdh.getPublicKey()
  const salt = fixed?.salt ?? randomBytes(16)

  const info = Buffer.concat([Buffer.from('WebPush: info\0'), browser, ours])
  const secret = hkdf(fromBase64Url(keys.auth), ecdh.computeSecret(browser), info, 32)
  const key = hkdf(salt, secret, 'Content-Encoding: aes128gcm\0', 16)
  const nonce = hkdf(salt, secret, 'Content-Encoding: nonce\0', 12)

  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  // 0x02 ends the last (only) record
  const sealed = Buffer.concat([
    cipher.update(payload),
    cipher.update(Uint8Array.of(2)),
    cipher.final(),
  ])
  const recordSize = Buffer.alloc(4)
  recordSize.writeUInt32BE(MAX_BODY)
  return Buffer.concat([
    salt,
    recordSize,
    Uint8Array.of(ours.length),
    ours,
    sealed,
    cipher.getAuthTag(),
  ])
}
