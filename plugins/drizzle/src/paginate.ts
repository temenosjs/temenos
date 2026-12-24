import {
  and,
  asc,
  Column,
  desc,
  eq,
  getTableColumns,
  gte,
  ilike,
  is,
  like,
  lte,
  or,
  Param,
  placeholder,
  SQL,
  count as sqlCount,
  type Table,
} from 'drizzle-orm'
import { Database, provider } from 'temenos'
import { notDeleted } from './columns/soft-delete'
import { isPostgres } from './dialect'

/** The part of a Drizzle client `paginate()` uses; the provider supplies the real one. */
interface SelectableClient {
  select(fields?: Record<string, unknown>): {
    from(table: Table): {
      where(condition: SQL | undefined): {
        orderBy(...order: SQL[]): {
          limit(n: number): { offset(n: number): PromiseLike<unknown[]> }
        }
      } & PromiseLike<unknown[]>
    }
  }
}

/** What `listQuery()` produced, as the handler received it. */
export interface ListQueryValues {
  page?: number | undefined
  limit?: number | undefined
  filter?: Record<string, unknown> | undefined
  sort?: string | undefined
  search?: string | undefined
  from?: Date | undefined
  to?: Date | undefined
}

export interface PaginateOptions {
  /** Columns a client may filter by, as `?filter[column]=` — the same list you gave `listQuery`. */
  filter?: readonly string[] | undefined
  /** Columns a client may sort by — the same list you gave `listQuery`. */
  sort?: readonly string[] | undefined
  /** Extra conditions of your own, for example the current user's rows. */
  where?: SQL | undefined
  /** The columns `?search=` looks through — the same list you gave `listQuery`. */
  search?: readonly string[] | undefined
  /** The date column `?from=` and `?to=` filter — the same one you gave `listQuery`. */
  range?: string | undefined
}

/** The shape `paginated()` describes. */
export interface Page<Row> {
  data: Row[]
  meta: { page: number; limit: number; total: number; totalPages: number }
}

function conditions(
  table: Table,
  query: ListQueryValues,
  options: PaginateOptions,
): (SQL | undefined)[] {
  const columns = getTableColumns(table) as Record<string, Column | undefined>
  const all: (SQL | undefined)[] = [options.where, notDeleted(table)]

  for (const [field, value] of Object.entries(query.filter ?? {})) {
    const column = columns[field]
    if (value === undefined || !column) continue
    all.push(eq(column, value))
  }

  if (query.search && options.search?.length) {
    const term = `%${query.search}%`
    const over: SQL[] = []
    for (const field of options.search) {
      const column = columns[field]
      if (column) over.push(isPostgres(table) ? ilike(column, term) : like(column, term))
    }
    if (over.length > 0) all.push(or(...over))
  }

  const range = options.range ? columns[options.range] : undefined
  if (range) {
    if (query.from) all.push(gte(range, query.from))
    if (query.to) all.push(lte(range, query.to))
  }
  return all
}

function ordering(table: Table, sort: string | undefined): SQL[] {
  if (!sort) return []
  const columns = getTableColumns(table) as Record<string, Column | undefined>
  const descending = sort.startsWith('-')
  const column = columns[descending ? sort.slice(1) : sort]
  return column ? [(descending ? desc : asc)(column)] : []
}

/**
 * The owner rule of a `resource()` list, as a column and a value instead of a finished `where`, so
 * the list query can still be built once and reused.
 */
export interface OwnerFilter {
  column: Column
  value: unknown
}

/** A Drizzle query built once and run again with new values (Drizzle's own unnamed prepare). */
interface Prepared {
  execute(values: Record<string, unknown>): Promise<unknown[]>
}

/** What a select builder carries at run time: the session the query will run on. */
interface Builder {
  session?: object
}

/** Different list shapes one table keeps per session; past it the cache starts over. */
const MAX_SHAPES = 200
const built = new WeakMap<object, WeakMap<Table, Map<string, Prepared>>>()

function reuse(session: object, table: Table, key: string, build: () => Prepared): Prepared {
  let tables = built.get(session)
  if (!tables) {
    tables = new WeakMap()
    built.set(session, tables)
  }
  let shapes = tables.get(table)
  if (!shapes) {
    shapes = new Map()
    tables.set(table, shapes)
  }
  let query = shapes.get(key)
  if (!query) {
    if (shapes.size >= MAX_SHAPES) shapes.clear()
    query = build()
    shapes.set(key, query)
  }
  return query
}

/**
 * A list query as a shape (which filters, search, range, owner and sort it uses) and the values that
 * fill it. Two requests with the same shape run the same SQL, so it is built once per shape; only
 * the values change. Each value goes through its column's encoder, as it would in `eq(column, v)`.
 */
function shapeOf(
  table: Table,
  query: ListQueryValues,
  options: PaginateOptions,
  owner: OwnerFilter | undefined,
  tenant?: OwnerFilter,
): { key: string; values: Record<string, unknown>; where: () => SQL | undefined } {
  const columns = getTableColumns(table) as Record<string, Column | undefined>
  const values: Record<string, unknown> = {}
  const keys: string[] = []
  const terms: (() => SQL | undefined)[] = [() => notDeleted(table)]
  const param = (name: string, column: Column) => new Param(placeholder(name), column)

  if (owner) {
    keys.push('o')
    values.o = owner.value
    terms.push(() => eq(owner.column, param('o', owner.column)))
  }
  if (tenant) {
    keys.push('t')
    values.t = tenant.value
    terms.push(() => eq(tenant.column, param('t', tenant.column)))
  }
  let n = 0
  for (const [field, value] of Object.entries(query.filter ?? {})) {
    const column = columns[field]
    if (value === undefined || !column) continue
    const name = `f${n++}`
    keys.push(`f:${field}`)
    values[name] = value
    terms.push(() => eq(column, param(name, column)))
  }
  if (query.search && options.search?.length) {
    const over = options.search.map((field) => columns[field]).filter((c) => c !== undefined)
    if (over.length > 0) {
      keys.push('s')
      values.s = `%${query.search}%`
      terms.push(() => or(...over.map((column) => ilike(column, placeholder('s')))))
    }
  }
  const range = options.range ? columns[options.range] : undefined
  if (range && query.from) {
    keys.push('from')
    values.from = query.from
    terms.push(() => gte(range, param('from', range)))
  }
  if (range && query.to) {
    keys.push('to')
    values.to = query.to
    terms.push(() => lte(range, param('to', range)))
  }
  return { key: keys.join('|'), values, where: () => and(...terms.map((term) => term())) }
}

/**
 * Runs a list query: the filters, sorting, search and paging `listQuery()` accepted, plus your own
 * `where`. Rows removed with `softDelete()` are left out. Returns the body `paginated()` describes.
 *
 * Give it the same `filter` / `sort` / `search` / `range` lists you gave `listQuery`, so a client
 * can never reach a column you did not allow.
 *
 * @example
 * import { listQuery, paginated } from 'temenos/schemas'
 * import { fromTable, paginate } from '@temenosjs/drizzle'
 *
 * const Book = fromTable(books)
 * const browsing = { filter: ['year'], sort: ['title'], search: ['title', 'author'] } as const
 *
 * export const bookRoutes = routes('/books').get('/', ({ query }) => paginate(books, query, browsing), {
 *   query: listQuery(Book, browsing),
 *   response: paginated(Book),
 * })
 */
export async function paginate<Row = Record<string, unknown>>(
  table: Table,
  query: ListQueryValues,
  options: PaginateOptions = {},
): Promise<Page<Row>> {
  return paginateOwned<Row>(table, query, options, undefined)
}

/**
 * `paginate()` with `resource()`'s owner rule, and its tenant (a column and the request's tenant). On Postgres, without a `where` of the caller's own,
 * each shape of list is built once and reused (Drizzle's query building was most of a list route's
 * own time). The total is counted only when the page cannot tell it: a page that is not full ends
 * the list, so its total is everything before it plus its rows.
 */
export async function paginateOwned<Row = Record<string, unknown>>(
  table: Table,
  query: ListQueryValues,
  options: PaginateOptions,
  owner: OwnerFilter | undefined,
  tenant?: OwnerFilter,
): Promise<Page<Row>> {
  const client = provider(Database).client as SelectableClient
  const page = Math.max(1, query.page ?? 1)
  const limit = Math.max(1, query.limit ?? 20)
  const offset = (page - 1) * limit

  let rows: unknown[]
  let count: () => Promise<{ value: number }[]>
  const session = (client.select() as Builder).session
  // an owner of null stays on the plain path, where Drizzle sends null without its column's encoder
  if (session && isPostgres(table) && !options.where && (!owner || owner.value != null)) {
    // reuse: same SQL for the same shape; only the values change
    const shape = shapeOf(table, query, options, owner, tenant)
    const sortKey = query.sort && ordering(table, query.sort).length > 0 ? query.sort : ''
    const select = reuse(session, table, `r|${shape.key}|${sortKey}`, () =>
      prepare(
        client
          .select()
          .from(table)
          .where(shape.where())
          .orderBy(...ordering(table, query.sort))
          .limit(placeholder('limit') as never)
          .offset(placeholder('offset') as never),
      ),
    )
    rows = await select.execute({ ...shape.values, limit, offset })
    count = () =>
      reuse(session, table, `c|${shape.key}`, () =>
        prepare(client.select({ value: sqlCount() }).from(table).where(shape.where())),
      ).execute(shape.values) as Promise<{ value: number }[]>
  } else {
    const where = and(
      ...conditions(table, query, {
        ...options,
        where: and(
          options.where,
          owner && eq(owner.column, owner.value),
          tenant && eq(tenant.column, tenant.value),
        ),
      }),
    )
    rows = await client
      .select()
      .from(table)
      .where(where)
      .orderBy(...ordering(table, query.sort))
      .limit(limit)
      .offset(offset)
    count = async () =>
      (await client.select({ value: sqlCount() }).from(table).where(where)) as { value: number }[]
  }

  // a page that is not full is the last one, so it already tells the total
  let total: number
  if (rows.length < limit && (rows.length > 0 || offset === 0)) total = offset + rows.length
  else total = Number((await count())[0]?.value ?? 0)

  return {
    data: rows as Row[],
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  }
}

/** Drizzle's own unnamed prepare: what running the builder does, minus building it again. */
function prepare(builder: unknown): Prepared {
  return withRowMapper((builder as { _prepare(): Prepared })._prepare())
}

/** What a prepared query carries for turning the driver's rows into objects. */
interface RowMapping {
  fields?: { path: string[]; field: unknown }[]
  customResultMapper?: (rows: unknown[][]) => unknown[]
}

/** A column or an SQL expression: how its value comes back from the driver. */
interface Decoder {
  mapFromDriverValue(value: unknown): unknown
}

/**
 * Drizzle turns each row into an object by finding, for every column of every row, what kind of
 * field it is and where in the object it goes (`mapResultRow`): about 5% of a list route. A query
 * that is reused knows all of that once. For a flat select (every field a column or an SQL
 * expression at the top level of the row, as `paginate()`'s are) this maps the rows the same way:
 * the same keys in the same order, `null` kept, every other value through the same decoder.
 * Anything else keeps Drizzle's own mapping (ADR-144).
 */
function withRowMapper(prepared: Prepared): Prepared {
  const mapping = prepared as unknown as RowMapping
  if (!Array.isArray(mapping.fields) || mapping.customResultMapper) return prepared
  const keys: string[] = []
  const decoders: Decoder[] = []
  for (const { path, field } of mapping.fields) {
    if (path.length !== 1) return prepared
    let decoder: Decoder | undefined
    if (is(field, Column)) decoder = field as unknown as Decoder
    else if (is(field, SQL)) decoder = (field as unknown as { decoder: Decoder }).decoder
    if (!decoder) return prepared
    keys.push(path[0] as string)
    decoders.push(decoder)
  }
  const width = keys.length
  mapping.customResultMapper = (rows) => {
    const out = new Array(rows.length)
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r] as unknown[]
      const result: Record<string, unknown> = {}
      for (let i = 0; i < width; i++) {
        const raw = row[i]
        result[keys[i] as string] =
          raw === null ? null : (decoders[i] as Decoder).mapFromDriverValue(raw)
      }
      out[r] = result
    }
    return out
  }
  return prepared
}
