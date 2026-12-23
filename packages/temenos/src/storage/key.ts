import { BadRequestException } from '../errors'

/** The longest storage key accepted, in characters (the limit of the common object stores, in bytes). */
export const MAX_KEY_LENGTH = 1024

/**
 * Why `key` cannot name a stored file, or `undefined` when it can. One rule for every provider: a
 * key is a relative path of plain parts, so it always names one object inside the app's own
 * container, bucket or folder.
 */
export function storageKeyProblem(key: unknown): string | undefined {
  if (typeof key !== 'string') return 'it must be a string'
  if (key.length === 0) return 'it is empty'
  if (key.length > MAX_KEY_LENGTH) return `it is longer than ${MAX_KEY_LENGTH} characters`
  if (key.startsWith('/')) return "it starts with '/'"
  if (key.includes('\\')) return 'it contains a backslash'
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i)
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return 'it contains a control character'
  }
  for (const part of key.split('/')) {
    if (part === '.' || part === '..') return `it has a '${part}' path part`
  }
  return undefined
}

/**
 * Throws a 400 (`INVALID_STORAGE_KEY`) unless `key` can name a stored file. Every `storage` method
 * that takes a key calls it before the provider sees the key.
 */
export function assertStorageKey(key: unknown): asserts key is string {
  const problem = storageKeyProblem(key)
  if (problem) {
    throw new BadRequestException(`This is not a valid storage key: ${problem}`, {
      code: 'INVALID_STORAGE_KEY',
    })
  }
}
