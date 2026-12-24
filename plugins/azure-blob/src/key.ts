/** The longest key accepted, in characters. */
const MAX_KEY_LENGTH = 1024

/**
 * Why `key` cannot name an object, or `undefined` when it can. The same rule as `storage` in
 * Temenos JS applies, checked here too so the plugin is safe when its provider is used directly:
 * a key is a relative path of plain parts, so it always names one object inside the configured container.
 */
export function keyProblem(key: unknown): string | undefined {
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
