import { FormatRegistry, TypeCompiler } from 'elysia/type-system'

/**
 * Elysia encodes a response whose schema holds a transform (above all `t.Date()`, which every
 * `createdAt` of a `fromTable()` row is) with TypeBox's `Encode`: a walk of the whole value that, at
 * every union it meets, checks each member against the value with the slow, uncompiled checker, then
 * runs the compiled check on the result. On a list of 20 rows with two dates each that walk was about
 * 15% of the route (ADR-143).
 *
 * This builds, once per compiled schema, an encoder that visits only the paths that hold a transform
 * and runs the transform there, with compiled checks where a union has to pick a member. It follows
 * TypeBox's own encode step by step (the same transform runs on the same value, objects on the way
 * are copied the same way); a schema it does not cover (references, a transform on an object or an
 * array, `additionalProperties` with a transform, intersections, records, tuples) keeps TypeBox's.
 * The compiled check on the result is unchanged, and anything that throws is run again through
 * TypeBox's own `Encode`, so an invalid response fails with the same error as before.
 */
const PATCHED = Symbol.for('temenos.responseEncode')
const Kind = Symbol.for('TypeBox.Kind')
const TransformKind = Symbol.for('TypeBox.Transform')

type Schema = Record<PropertyKey, unknown> & {
  [Kind]?: string
  [TransformKind]?: { Encode(value: unknown): unknown }
  properties?: Record<string, Schema>
  items?: Schema | Schema[]
  anyOf?: Schema[]
  additionalProperties?: unknown
}
type Encoder = (value: unknown) => unknown

interface TypeCheck {
  schema: Schema
  references: Schema[]
  hasTransform: boolean
  checkFunc(value: unknown): boolean
  Encode(value: unknown): unknown
}

/** Not one of TypeBox's transforms anywhere below; `undefined` when it cannot tell (references). */
function plain(schema: unknown): boolean | undefined {
  if (!schema || typeof schema !== 'object') return true
  const s = schema as Schema
  if (TransformKind in s) return false
  const kind = s[Kind]
  if (kind === 'Ref' || kind === 'This' || kind === 'Import') return undefined
  let all: boolean | undefined = true
  const visit = (child: unknown) => {
    if (all === undefined) return
    const answer = plain(child)
    if (answer === undefined) all = undefined
    else if (!answer) all = false
  }
  for (const key of ['properties', 'patternProperties', '$defs'] as const) {
    const children = s[key]
    if (children && typeof children === 'object')
      for (const child of Object.values(children)) visit(child)
  }
  for (const key of ['anyOf', 'allOf', 'oneOf'] as const) {
    const children = s[key]
    if (Array.isArray(children)) for (const child of children) visit(child)
  }
  if (Array.isArray(s.items)) for (const child of s.items) visit(child)
  else visit(s.items)
  visit(s.additionalProperties)
  visit(s.unevaluatedProperties)
  visit(s.not)
  return all
}

const unchanged: Encoder = (value) => value

/** The encoder of `schema`, or `undefined` where TypeBox's own walk has to do it. */
function encoderOf(schema: Schema, references: Schema[]): Encoder | undefined {
  const isPlain = plain(schema)
  if (isPlain === undefined) return undefined
  if (isPlain) return copier(schema)

  const transform = schema[TransformKind]
  if (transform) {
    // a transform with no other transform inside: TypeBox ends in running it on the value as it came
    // (for a union, whichever member matched; for anything else, before visiting the children)
    const inner = { ...schema }
    delete inner[TransformKind]
    if (!plain(inner)) return undefined
    const kind = schema[Kind]
    if (
      kind === 'Object' ||
      kind === 'Array' ||
      kind === 'Intersect' ||
      kind === 'Record' ||
      kind === 'Tuple'
    )
      return undefined
    return (value) => transform.Encode(value)
  }

  switch (schema[Kind]) {
    case 'Object': {
      if (schema.additionalProperties && typeof schema.additionalProperties === 'object')
        return undefined
      const entries: [string, Encoder, boolean][] = []
      for (const [key, child] of Object.entries(schema.properties ?? {})) {
        const encode = encoderOf(child, references)
        if (!encode) return undefined
        entries.push([key, encode, child[Kind] === 'Undefined'])
      }
      return (value) => {
        if (value === null || typeof value !== 'object') return value
        const copy = { ...(value as Record<string, unknown>) }
        for (const [key, encode, undefinedSchema] of entries) {
          if (!(key in copy)) continue
          if (copy[key] === undefined && !undefinedSchema) continue
          copy[key] = encode(copy[key])
        }
        return copy
      }
    }
    case 'Array': {
      if (!schema.items || Array.isArray(schema.items)) return undefined
      const encode = encoderOf(schema.items, references)
      if (!encode) return undefined
      return (value) => (Array.isArray(value) ? value.map((item) => encode(item)) : value)
    }
    case 'Union': {
      const members: { check: (value: unknown) => boolean; encode: Encoder }[] = []
      for (const member of schema.anyOf ?? []) {
        const encode = encoderOf(member, references)
        if (!encode) return undefined
        const compiled = TypeCompiler.Compile(member as never, references as never)
        members.push({ check: (value) => compiled.Check(value), encode })
      }
      const whole = TypeCompiler.Compile(schema as never, references as never)
      return (value) => {
        for (const member of members) if (member.check(value)) return member.encode(value)
        for (const member of members) {
          const encoded = member.encode(value)
          if (whole.Check(encoded)) return encoded
        }
        return value
      }
    }
    default:
      return undefined
  }
}

/**
 * A schema with no transform still has its objects and arrays copied by TypeBox's walk. The copy is
 * kept for objects and arrays at the top of such a part (a class instance loses its prototype there
 * as before); below it, the values are the same either way once they are sent as JSON.
 */
function copier(schema: Schema): Encoder {
  const kind = schema[Kind]
  if (kind === 'Object')
    return (value) =>
      value !== null && typeof value === 'object' ? { ...(value as object) } : value
  if (kind === 'Array') return (value) => (Array.isArray(value) ? [...value] : value)
  return unchanged
}

const encoders = new WeakMap<object, Encoder | null>()

/** `0`-`9` at `at`, as a number; -1 for anything else. */
function digit(value: string, at: number): number {
  const code = value.charCodeAt(at) - 48
  return code >= 0 && code <= 9 ? code : -1
}
const two = (value: string, at: number): number => {
  const high = digit(value, at)
  const low = digit(value, at + 1)
  return high < 0 || low < 0 ? -1 : high * 10 + low
}

/**
 * Whether `value` is exactly what `Date#toISOString()` writes, for a date every engine accepts
 * (`YYYY-MM-DDTHH:mm:ss.sssZ`, day 1 to 28). Elysia's `date-time` check says yes to all of these,
 * after a regex and a `new Date()`; anything else still goes to it.
 */
export function isPlainIsoDate(value: string): boolean {
  if (value.length !== 24) return false
  if (value[4] !== '-' || value[7] !== '-' || value[10] !== 'T' || value[13] !== ':') return false
  if (value[16] !== ':' || value[19] !== '.' || value[23] !== 'Z') return false
  if (two(value, 0) < 0 || two(value, 2) < 0 || digit(value, 20) < 0) return false
  if (digit(value, 21) < 0 || digit(value, 22) < 0) return false
  const month = two(value, 5)
  const day = two(value, 8)
  const hour = two(value, 11)
  const minute = two(value, 14)
  const second = two(value, 17)
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 28 &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59
  )
}

/**
 * The check after encoding runs Elysia's `date-time` format on every date it just wrote (a third of
 * the encoding). The strings `toISOString()` writes are answered here first.
 */
function fastDateTimeFormat(): void {
  const check = FormatRegistry.Get('date-time') as ((value: string) => boolean) & {
    [PATCHED]?: true
  }
  if (!check || check[PATCHED]) return
  const fast = (value: string) => isPlainIsoDate(value) || check(value)
  Object.defineProperty(fast, PATCHED, { value: true })
  FormatRegistry.Set('date-time', fast)
}

/** Idempotent; called by `createApp()`. */
export function fastResponseEncode(): void {
  fastDateTimeFormat()
  const sample = TypeCompiler.Compile({ type: 'string', [Kind]: 'String' } as never)
  const prototype = Object.getPrototypeOf(sample) as TypeCheck & { [PATCHED]?: true }
  if (prototype[PATCHED] || typeof prototype.Encode !== 'function') return
  const original = prototype.Encode
  prototype.Encode = function (this: TypeCheck, value: unknown): unknown {
    if (!this.hasTransform) return original.call(this, value)
    let encode = encoders.get(this)
    if (encode === undefined) {
      try {
        encode = encoderOf(this.schema, this.references ?? []) ?? null
      } catch {
        encode = null
      }
      encoders.set(this, encode)
    }
    if (encode === null) return original.call(this, value)
    try {
      const encoded = encode(value)
      if (this.checkFunc(encoded)) return encoded
    } catch {
      // TypeBox's own walk raises the error Elysia reports
    }
    return original.call(this, value)
  }
  Object.defineProperty(prototype, PATCHED, { value: true })
}
