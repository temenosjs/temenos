import { t } from 'elysia'

/**
 * Elysia's `t.Numeric()`, `t.Integer()`, `t.BooleanString()` and its other string-coercing types put
 * a `default` on their string member (`0`, `false`, or `undefined` when none was given), only so
 * its own error message can show an example value. A route whose params, query, headers or body
 * holds one of those then looks like it has defaults, and Elysia walks the whole schema on every
 * request to apply them (`applySchemaDefaults`): 12 to 20 µs on a route with an `:id` number, about
 * 40% of a request that does nothing else. The same happens when Elysia coerces a `t.Number()` in a
 * query or params into `t.Numeric()` for us.
 *
 * Temenos JS answers validation errors in its own shape and never shows that example, so the filler
 * `default` is dropped where these types are made. A `default` the app gave is kept, and so is the
 * behaviour: a missing value is still missing, a given default still applies (ADR-141).
 *
 * Elysia calls these through the same exported `t` when it coerces, which is why the functions are
 * replaced on it rather than wrapped in Temenos JS's own `t` only.
 */
const PATCHED = Symbol.for('temenos.fillerDefaults')

type Schema = Record<PropertyKey, unknown> & { anyOf?: Schema[]; default?: unknown }
type Factory = (...args: unknown[]) => Schema

/** The member Elysia gives `default: 0` or `false` no matter what the app asked for. */
const ALWAYS_FILLER = new Set(['Numeric', 'Integer', 'BooleanString'])
/** These copy the app's `default` (often `undefined`) onto their members. */
const COPIED = ['Date', 'ObjectString', 'ArrayString', 'ArrayQuery']

function dropFillers(schema: Schema, always: boolean): Schema {
  const members = schema?.anyOf
  if (!Array.isArray(members)) return schema
  for (const member of members) {
    if (!member || typeof member !== 'object' || !('default' in member)) continue
    if (member.default === undefined || (always && member.type === 'string')) delete member.default
  }
  return schema
}

/** Idempotent; called where `t` is made (`schemas/t.ts`) and again by `createApp()`. */
export function dropFillerDefaults(): void {
  const types = t as unknown as Record<string | symbol, unknown>
  if (types[PATCHED]) return
  for (const name of [...ALWAYS_FILLER, ...COPIED]) {
    const make = types[name] as Factory | undefined
    if (typeof make !== 'function') continue
    const always = ALWAYS_FILLER.has(name)
    types[name] = function (this: unknown, ...args: unknown[]) {
      return dropFillers(make.apply(this, args), always)
    }
  }
  Object.defineProperty(types, PATCHED, { value: true })
}
