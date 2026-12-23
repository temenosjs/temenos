import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { IV_BYTES, loadKeys } from './keys'

/**
 * Encrypts bytes with the current `ENCRYPTION_KEY` (AES-256-GCM), for `pii` files. Layout:
 * `TMNE` · key id (8 ascii) · iv (12) · tag (16) · ciphertext of `[type length (2)] [type] [data]`,
 * so the original media type is protected and travels with the file.
 */
export function sealBytes(data: Uint8Array, type: string): Uint8Array {
  const [key] = loadKeys()
  if (!key) throw new Error('no encryption key')
  const typeBytes = new TextEncoder().encode(type)
  const plain = new Uint8Array(2 + typeBytes.length + data.length)
  new DataView(plain.buffer).setUint16(0, typeBytes.length)
  plain.set(typeBytes, 2)
  plain.set(data, 2 + typeBytes.length)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key.bytes, iv)
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([
    Buffer.from('TMNE'),
    Buffer.from(key.id, 'ascii'),
    iv,
    cipher.getAuthTag(),
    body,
  ])
}

/** What `sealBytes` made, opened again with the key that made it (current or previous). */
export function openBytes(sealed: Uint8Array): { data: Uint8Array; type: string } {
  const buffer = Buffer.from(sealed)
  if (buffer.subarray(0, 4).toString('ascii') !== 'TMNE') {
    throw new Error('This file was not encrypted by Temenos JS.')
  }
  const id = buffer.subarray(4, 12).toString('ascii')
  const key = loadKeys().find((k) => k.id === id)
  if (!key) {
    throw new Error(
      `This file was encrypted with key ${id}, which is not configured. Add that key to ENCRYPTION_KEYS_PREVIOUS to read it.`,
    )
  }
  const iv = buffer.subarray(12, 12 + IV_BYTES)
  const tag = buffer.subarray(12 + IV_BYTES, 28 + IV_BYTES)
  const decipher = createDecipheriv('aes-256-gcm', key.bytes, iv)
  decipher.setAuthTag(tag)
  const plain = Buffer.concat([decipher.update(buffer.subarray(28 + IV_BYTES)), decipher.final()])
  const typeLength = plain.readUInt16BE(0)
  return {
    type: plain.subarray(2, 2 + typeLength).toString('utf8'),
    data: plain.subarray(2 + typeLength),
  }
}
