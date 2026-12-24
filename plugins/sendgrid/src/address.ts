/**
 * `Library <library@example.com>` split into the name and the address, or `undefined` when the
 * text is not of that shape. The name may be in double quotes (`"Reader, Ann" <ann@example.com>`).
 * Read character by character, so its time grows only with the length of the text.
 */
export function splitAddress(value: string): { name: string; address: string } | undefined {
  const text = value.trim()
  if (!text.endsWith('>')) return undefined
  const open = text.lastIndexOf('<')
  if (open < 0) return undefined
  const address = text.slice(open + 1, -1)
  if (address === '' || address.includes('>')) return undefined
  const name = text.slice(0, open).trimEnd()
  if (name.includes('<')) return undefined
  return { name: unquoted(name) ?? name, address }
}

/** The text inside `"..."` with its escapes removed, or `undefined` when it is not one quoted run. */
function unquoted(name: string): string | undefined {
  if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return undefined
  let out = ''
  for (let i = 1; i < name.length - 1; i++) {
    const char = name[i] as string
    if (char === '"') return undefined
    if (char !== '\\') {
      out += char
      continue
    }
    // a backslash takes the next character with it; the closing quote is not one it can take
    if (i + 1 >= name.length - 1) return undefined
    const next = name[++i] as string
    if (next === '\n' || next === '\r' || next === '\u2028' || next === '\u2029') return undefined
    out += next
  }
  return out
}
