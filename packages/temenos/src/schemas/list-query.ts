import type {
  TDate,
  TInteger,
  TLiteral,
  TObject,
  TOptional,
  TString,
  TUnion,
} from '@sinclair/typebox'
import type { TProperties, TSchema } from './internal'
import { quietDefault } from './quiet-default'
import { t } from './t'

/** A TypeBox object schema, which is what `listQuery` reads its field types from. */
interface ObjectSchema extends TSchema {
  properties?: Record<string, TSchema>
}

export interface ListQueryOptions<Field extends string> {
  /** Fields a client may filter on, as `?filter[field]=value`. Anything else is rejected. */
  filter?: readonly Field[] | undefined
  /** Fields a client may sort by, as `?sort=field` or `?sort=-field` (descending). */
  sort?: readonly Field[] | undefined
  /** Fields `?search=` looks through. Listing them documents the route; `paginate()` applies them. */
  search?: readonly Field[] | undefined
  /** Adds `?from=` and `?to=`, filtering this date field. */
  range?: Field | undefined
}

/**
 * The schema a filter value is validated against: the item's own field, unwrapped and made
 * coercible. A query string carries text, and Elysia coerces numbers inside `filter` on its own but
 * not booleans, so a boolean field becomes `t.BooleanString()`.
 */
function filterable(schema: TSchema | undefined): TSchema {
  if (!schema) return t.Optional(t.String())
  const inner = schema as { anyOf?: TSchema[]; type?: string }
  // t.Optional / t.Nullable widen the field; a filter matches the value itself
  const options = inner.anyOf?.filter((part) => (part as { type?: string }).type !== 'null')
  const field = (options?.length === 1 ? options[0] : schema) as TSchema & { type?: string }
  return t.Optional(field.type === 'boolean' ? t.BooleanString() : field)
}

/**
 * The query parameters of a list route: paging, plus only the filtering, sorting, searching and
 * date range you allow. Field types come from `item`, so `?filter[year]=abc` is a
 * `400 VALIDATION_FAILED` and a client sees the allowed values in the API reference.
 *
 * Pair it with `paginate()`, which applies exactly what this accepted.
 *
 * @example
 * import { t } from 'temenos'
 * import { listQuery, paginated } from 'temenos/schemas'
 *
 * const Book = t.Object({ id: t.Integer(), title: t.String(), year: t.Integer() })
 *
 * export const bookRoutes = routes('/books').get('/', ({ query }) => bookService.list(query), {
 *   query: listQuery(Book, { filter: ['year'], sort: ['title', 'year'], search: ['title'] }),
 *   response: paginated(Book),
 * })
 * // GET /books?page=2&filter[year]=1925&sort=-title&search=gatsby
 */
export function listQuery<
  const Item extends ObjectSchema,
  const Options extends ListQueryOptions<Extract<keyof Item['properties'], string>>,
>(item: Item, options: Options = {} as Options) {
  const properties = (item.properties ?? {}) as Record<string, TSchema>
  // optional for the client, but the defaults still apply, so a handler always has both; Temenos
  // applies them itself, which is cheaper than Elysia's walk of the whole query (ADR-144)
  const fields: TProperties = {
    page: quietDefault(t.Optional(t.Integer({ minimum: 1, default: 1 }))),
    limit: quietDefault(t.Optional(t.Integer({ minimum: 1, maximum: 100, default: 20 }))),
  }

  if (options.filter?.length) {
    const allowed: TProperties = {}
    for (const field of options.filter) allowed[field] = filterable(properties[field])
    fields.filter = t.Optional(
      t.Object(allowed, { description: 'Filter by field: ?filter[field]=value' }),
    )
  }

  if (options.sort?.length) {
    const values = options.sort.flatMap((field) => [field, `-${field}`])
    fields.sort = t.Optional(
      t.Union(
        values.map((value) => t.Literal(value)),
        { description: 'Sort by a field; a leading - sorts descending' },
      ),
    )
  }

  if (options.search?.length) {
    fields.search = t.Optional(
      t.String({
        minLength: 1,
        description: `Searches ${options.search.join(', ')}`,
      }),
    )
  }

  if (options.range) {
    fields.from = t.Optional(t.Date({ description: `Only ${options.range} on or after this` }))
    fields.to = t.Optional(t.Date({ description: `Only ${options.range} on or before this` }))
  }

  return t.Object(fields) as unknown as ListQuerySchema<Item, Options>
}

/** What `listQuery()` returns, so handlers and Eden clients see the exact query shape. */
type ListQuerySchema<Item extends ObjectSchema, Options extends ListQueryOptions<string>> = TObject<
  { page: TOptional<TInteger>; limit: TOptional<TInteger> } & FilterField<Item, Options> &
    SortField<Options> &
    SearchField<Options> &
    RangeFields<Options>
>

/** An option that was not given adds no field, which is what an empty object means below. */
// biome-ignore lint/complexity/noBannedTypes: {} is exactly "adds nothing to the object"
type NoField = {}

type FilterField<
  Item extends ObjectSchema,
  Options extends ListQueryOptions<string>,
> = Options['filter'] extends readonly string[]
  ? {
      filter: TOptional<
        TObject<{
          [K in Options['filter'][number]]: TOptional<NonNullable<Item['properties']>[K]>
        }>
      >
    }
  : NoField

type SortField<Options extends ListQueryOptions<string>> = Options['sort'] extends readonly string[]
  ? {
      sort: TOptional<TUnion<TLiteral<Options['sort'][number] | `-${Options['sort'][number]}`>[]>>
    }
  : NoField

type SearchField<Options extends ListQueryOptions<string>> =
  Options['search'] extends readonly string[] ? { search: TOptional<TString> } : NoField

type RangeFields<Options extends ListQueryOptions<string>> = Options['range'] extends string
  ? { from: TOptional<TDate>; to: TOptional<TDate> }
  : NoField
