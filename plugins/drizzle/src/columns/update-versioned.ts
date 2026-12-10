import {
  and,
  eq,
  type InferInsertModel,
  type InferSelectModel,
  type SQL,
  type Table,
} from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { ConflictException, Database, provider } from 'temenos'

/** The part of a Drizzle client this helper uses; the provider's client is checked at run time. */
interface UpdatableClient {
  update(table: Table): {
    set(values: Record<string, unknown>): {
      where(condition: SQL | undefined): { returning(): PromiseLike<Record<string, unknown>[]> }
    }
  }
}

/** A table with the columns `version()` adds, plus the `id` the row is found by. */
export type VersionedTable = Table & { id: PgColumn; version: PgColumn }

/**
 * Updates a row only if nobody else changed it first, and raises its `version` by one. When another
 * write got there first the row no longer matches and you get a `409 STALE_VERSION` instead of
 * silently overwriting their change.
 *
 * Pass the `row` you read (its `id` and `version`); a row that was deleted meanwhile also gives
 * `409 STALE_VERSION`. Uses the database of the app's database plugin, and joins the open
 * `transaction()` when there is one.
 *
 * @example
 * import { updateVersioned } from '@temenos/drizzle/columns'
 *
 * export const bookService = {
 *   async rename(id: number, title: string) {
 *     const [book] = await db.select().from(books).where(eq(books.id, id))
 *     if (!book) throw new NotFoundException('Book not found')
 *     return updateVersioned(books, book, { title })
 *   },
 * }
 */
export async function updateVersioned<const T extends VersionedTable>(
  table: T,
  row: { id: T['id']['_']['data']; version: number },
  changes: Partial<Omit<InferInsertModel<T>, 'id' | 'version'>>,
): Promise<InferSelectModel<T>> {
  const client = provider(Database).client as UpdatableClient
  const [updated] = await client
    .update(table)
    .set({ ...changes, version: row.version + 1 })
    .where(and(eq(table.id, row.id), eq(table.version, row.version)))
    .returning()
  if (!updated) {
    throw new ConflictException(
      'This record was changed by someone else. Reload it and try again.',
      {
        code: 'STALE_VERSION',
      },
    )
  }
  return updated as InferSelectModel<T>
}
