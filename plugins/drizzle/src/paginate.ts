import {
  and,
  asc,
  type Column,
  count,
  desc,
  eq,
  getTableColumns,
  gte,
  ilike,
  like,
  lte,
  or,
  type SQL,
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
  const client = provider(Database).client as SelectableClient
  const where = and(...conditions(table, query, options))
  const columns = getTableColumns(table) as Record<string, Column | undefined>

  const [totals] = (await client.select({ value: count() }).from(table).where(where)) as {
    value: number
  }[]
  const total = Number(totals?.value ?? 0)

  const page = Math.max(1, query.page ?? 1)
  const limit = Math.max(1, query.limit ?? 20)
  const order: SQL[] = []
  if (query.sort) {
    const descending = query.sort.startsWith('-')
    const column = columns[descending ? query.sort.slice(1) : query.sort]
    if (column) order.push((descending ? desc : asc)(column))
  }

  const rows = await client
    .select()
    .from(table)
    .where(where)
    .orderBy(...order)
    .limit(limit)
    .offset((page - 1) * limit)

  return {
    data: rows as Row[],
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  }
}
