import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { IV_BYTES, type Key, PREVIOUS_ENV as PREVIOUS } from './keys'

function open(key: Key, iv: Buffer, tag: Buffer, body: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key.bytes, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
}

const b64 = (value: string) => Buffer.from(value, 'base64')

/** `encrypt` with a given key set (its first key encrypts). */
export function encryptWith(keys: readonly Key[], text: string): string {
  const [key] = keys as [Key]
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key.bytes, iv)
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return [
    'v2',
    key.id,
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    body.toString('base64'),
  ].join(':')
}

/** `decrypt` with a given key set. */
export function decryptWith(keys: readonly Key[], stored: string, previousEnv = PREVIOUS): string {
  const parts = stored.split(':')
  const unreadable = () =>
    new Error('This value could not be decrypted: the key is wrong or the stored text was changed.')
  if (parts[0] === 'v2' && parts.length === 5) {
    const [, id, iv, tag, body] = parts as [string, string, string, string, string]
    const key = keys.find((k) => k.id === id)
    if (!key) {
      throw new Error(
        `This value was encrypted with key ${id}, which is not configured. Add that key to ${previousEnv} (comma separated) to read it.`,
      )
    }
    try {
      return open(key, b64(iv), b64(tag), b64(body))
    } catch {
      throw unreadable()
    }
  }
  // the first format carried no key id: try each key in turn
  if (parts[0] === 'v1' && parts.length === 4) {
    const [, iv, tag, body] = parts as [string, string, string, string]
    for (const key of keys) {
      try {
        return open(key, b64(iv), b64(tag), b64(body))
      } catch {}
    }
    throw unreadable()
  }
  throw new Error(
    'decrypt() cannot read this value: it was not written by encrypt(), or by a newer version of Temenos JS.',
  )
}
