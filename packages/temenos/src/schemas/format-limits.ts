import { FormatRegistry } from 'elysia/type-system'

/**
 * The longest value each of these string formats is checked for. Their checks are regular
 * expressions that take time out of proportion on a very long value (a megabyte of text in a
 * `format: 'uri'` field held the process for a quarter of a second per check), and no real value
 * of the format is anywhere near as long. A longer value is not of the format; it is refused
 * without running the expression.
 */
const LONGEST: Record<string, number> = {
  uri: 8192,
  url: 8192,
  'uri-reference': 8192,
  'uri-template': 8192,
  email: 320,
  'date-time': 128,
  'iso-date-time': 128,
  'json-pointer': 8192,
  regex: 8192,
  emoji: 8192,
}

const LIMITED = Symbol.for('temenos.format.limited')
type Check = ((value: string) => boolean) & { [LIMITED]?: true }

/** Puts the length check in front of each format's own check. Safe to call again. */
export function limitFormatLengths(): void {
  for (const [name, longest] of Object.entries(LONGEST)) {
    const check = FormatRegistry.Get(name) as Check | undefined
    if (!check || check[LIMITED]) continue
    const limited: Check = (value) => value.length <= longest && check(value)
    Object.defineProperty(limited, LIMITED, { value: true })
    FormatRegistry.Set(name, limited)
  }
}

limitFormatLengths()
