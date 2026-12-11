import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createCipheriv, randomBytes } from 'node:crypto'
import { decrypt, encrypt, hash, reencrypt, verify } from '../src/crypto'
import { TemenosConfigError } from '../src/errors/config-error'

const key = (byte: number) => Buffer.alloc(32, byte).toString('base64')
const KEY_A = key(1)
const KEY_B = key(2)
const KEY_C = key(3)

const saved = { k: process.env.ENCRYPTION_KEY, p: process.env.ENCRYPTION_KEYS_PREVIOUS }
const use = (current: string | undefined, previous?: string) => {
  if (current === undefined) delete process.env.ENCRYPTION_KEY
  else process.env.ENCRYPTION_KEY = current
  if (previous === undefined) delete process.env.ENCRYPTION_KEYS_PREVIOUS
  else process.env.ENCRYPTION_KEYS_PREVIOUS = previous
}
beforeEach(() => use(KEY_A))
afterEach(() => use(saved.k, saved.p))

describe('hash and verify', () => {
  it('hashes a password to argon2id and verifies it', async () => {
    const stored = await hash('correct horse battery staple')
    expect(stored.startsWith('$argon2id$')).toBe(true)
    expect(await verify('correct horse battery staple', stored)).toBe(true)
    expect(await verify('wrong', stored)).toBe(false)
  })

  it('salts: the same password hashes differently each time', async () => {
    expect(await hash('same')).not.toBe(await hash('same'))
  })

  it('says no, never throws, for a value that is not a hash', async () => {
    expect(await verify('x', 'not-a-hash')).toBe(false)
    expect(await verify('x', '')).toBe(false)
  })

  it('verifies a bcrypt hash from an older system', async () => {
    const old = await Bun.password.hash('legacy', { algorithm: 'bcrypt', cost: 4 })
    expect(await verify('legacy', old)).toBe(true)
  })
})

describe('encrypt and decrypt', () => {
  it('round-trips, including unicode and empty text', () => {
    for (const text of ['+919876543210', 'நன்றி 📚', '']) expect(decrypt(encrypt(text))).toBe(text)
  })

  it('is not readable and differs every time', () => {
    const a = encrypt('secret value')
    expect(a).not.toContain('secret')
    expect(a.startsWith('v2:')).toBe(true)
    expect(encrypt('secret value')).not.toBe(a)
  })

  it('refuses a value that was changed', () => {
    const parts = encrypt('secret value').split(':')
    const body = Buffer.from(parts[4] as string, 'base64')
    body[0] = (body[0] as number) ^ 1
    parts[4] = body.toString('base64')
    expect(() => decrypt(parts.join(':'))).toThrow(/could not be decrypted/)
  })

  it('refuses text that was never encrypted', () => {
    expect(() => decrypt('+919876543210')).toThrow(/cannot read/)
  })

  it('accepts a hex key as well as base64', () => {
    use(Buffer.alloc(32, 9).toString('hex'))
    expect(decrypt(encrypt('x'))).toBe('x')
  })
})

describe('key rotation', () => {
  it('reads old values with an old key kept in ENCRYPTION_KEYS_PREVIOUS', () => {
    const old = encrypt('before rotation')
    use(KEY_B, KEY_A)
    expect(decrypt(old)).toBe('before rotation')
    // and writes with the new key: the old key alone can no longer read it
    const fresh = encrypt('after rotation')
    use(KEY_A)
    expect(() => decrypt(fresh)).toThrow(/not configured/)
  })

  it('names the missing key in a way that can be found, never printing a key', () => {
    const old = encrypt('x')
    use(KEY_B)
    try {
      decrypt(old)
      throw new Error('should have thrown')
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain('ENCRYPTION_KEYS_PREVIOUS')
      expect(message).toMatch(/[0-9a-f]{8}/)
      expect(message).not.toContain(KEY_A)
    }
  })

  it('keeps several old keys, newest first or not', () => {
    const one = encrypt('one')
    use(KEY_B)
    const two = encrypt('two')
    use(KEY_C, `${KEY_B}, ${KEY_A}`)
    expect(decrypt(one)).toBe('one')
    expect(decrypt(two)).toBe('two')
  })

  it('reencrypt moves a value to the current key and leaves a current one alone', () => {
    const old = encrypt('moveme')
    use(KEY_B, KEY_A)
    const moved = reencrypt(old)
    expect(moved).not.toBe(old)
    use(KEY_B) // the old key is gone
    expect(decrypt(moved)).toBe('moveme')
    expect(reencrypt(moved)).toBe(moved)
  })
})

describe('values written by the first encrypted() (v1)', () => {
  const v1 = (plain: string, keyBase64: string) => {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv)
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return [
      'v1',
      iv.toString('base64'),
      cipher.getAuthTag().toString('base64'),
      body.toString('base64'),
    ].join(':')
  }

  it('still decrypt, with the current or a previous key', () => {
    expect(decrypt(v1('old row', KEY_A))).toBe('old row')
    use(KEY_B, KEY_A)
    expect(decrypt(v1('old row', KEY_A))).toBe('old row')
  })

  it('reencrypt turns them into v2', () => {
    expect(reencrypt(v1('old row', KEY_A)).startsWith('v2:')).toBe(true)
  })
})

describe('configuration errors', () => {
  it('says how to make a key when there is none', () => {
    use(undefined)
    expect(() => encrypt('x')).toThrow(TemenosConfigError)
    expect(() => encrypt('x')).toThrow(/openssl rand -base64 32/)
  })

  it('refuses a key that is not 32 bytes, without printing it', () => {
    use('too-short-secret')
    expect(() => encrypt('x')).toThrow(/32 bytes/)
    try {
      encrypt('x')
    } catch (error) {
      expect((error as Error).message).not.toContain('too-short-secret')
    }
  })

  it('names the entry of ENCRYPTION_KEYS_PREVIOUS that is wrong', () => {
    use(KEY_A, `${KEY_B},nope`)
    expect(() => encrypt('x')).toThrow(/ENCRYPTION_KEYS_PREVIOUS.*#2/)
  })

  it('picks up a changed environment without a restart of the module', () => {
    const first = encrypt('x')
    use(KEY_B)
    expect(() => decrypt(first)).toThrow()
    use(KEY_A)
    expect(decrypt(first)).toBe('x')
  })
})
