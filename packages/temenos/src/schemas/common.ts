import type { TSchema } from './internal'
import { refine } from './refine'
import { t } from './t'

/** A route parameter `:id` that must be a uuid. Use as `params: IdParam`. */
export const IdParam = t.Object({ id: t.String({ format: 'uuid' }) })

/**
 * `?page=` and `?limit=` of a list route: whole numbers, `page` from 1 (default 1) and `limit`
 * from 1 to 100 (default 20). Use as `query: Pagination`.
 */
export const Pagination = t.Object({
  page: t.Integer({ minimum: 1, default: 1 }),
  limit: t.Integer({ minimum: 1, maximum: 100, default: 20 }),
})

/** `?from=` and `?to=` as dates; `to` must not be before `from`. Use as `query: DateRange`. */
export const DateRange = refine(t.Object({ from: t.Date(), to: t.Date() }), [
  { path: 'to', message: 'to must not be before from', check: (range) => range.to >= range.from },
])

/**
 * The shape of a list response: `{ data, meta: { page, limit, total, totalPages } }`.
 *
 * @example
 * import { t } from 'temenos'
 * import { paginated } from 'temenos/schemas'
 *
 * const BookPage = paginated(t.Object({ id: t.String(), title: t.String() }))
 */
export function paginated<const Item extends TSchema>(item: Item) {
  return t.Object({
    data: t.Array(item),
    meta: t.Object({
      page: t.Integer(),
      limit: t.Integer(),
      total: t.Integer(),
      totalPages: t.Integer(),
    }),
  })
}
