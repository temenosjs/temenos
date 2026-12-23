import { t as elysiaT } from 'elysia'
import { TypeCompiler } from 'elysia/type-system'
import { dropFillerDefaults } from '../elysia/schema-defaults'
import './format-limits'

// before any schema is made: Elysia's string-coercing types lose their filler defaults (ADR-141)
dropFillerDefaults()

type TSchema = Parameters<typeof elysiaT.Array>[0]
type ArrayOptions = NonNullable<Parameters<typeof elysiaT.Array>[1]>

function firstMessage(compiled: ReturnType<typeof TypeCompiler.Compile>, value: unknown): string {
  const first = compiled.Errors(value).First()
  return first ? first.message : 'invalid value'
}

/**
 * A comma-separated string decoded to an array: `'a, b,,c'` becomes `['a', 'b', 'c']`. Items are
 * trimmed, empty items are dropped, and each item is validated and decoded by `item`.
 *
 * @example
 * import { t } from 'temenos'
 *
 * const origins = t.CommaList(t.String({ format: 'uri' }))
 * const ids = t.CommaList(t.Numeric())
 */
/** Marks a `t.CommaList` schema, so tools can say "list" (`describeEnv`). */
export const COMMA_LIST = Symbol.for('temenos.commaList')

function CommaList<const Item extends TSchema>(item: Item, options?: ArrayOptions) {
  const compiled = TypeCompiler.Compile(item)
  const schema = elysiaT
    .Transform(elysiaT.String(options as never))
    .Decode((value): Item['static'][] =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
        .map((part) => {
          if (!compiled.Check(part))
            throw new Error(`'${part}' is not valid: ${firstMessage(compiled, part)}`)
          return compiled.Decode(part)
        }),
    )
    .Encode((items) => items.join(','))
  Object.defineProperty(schema, COMMA_LIST, { value: true })
  return schema
}

/**
 * Elysia's `t` (TypeBox with Elysia's extras such as `t.Numeric` and `t.File`) plus Temenos JS's
 * own schemas. Use it for every schema in an app.
 */
export const t: typeof elysiaT & { CommaList: typeof CommaList } = Object.create(elysiaT, {
  CommaList: { value: CommaList, enumerable: true },
})
