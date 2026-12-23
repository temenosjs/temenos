import { getTableName, type SQL, sql } from 'drizzle-orm'
import { bigint, boolean, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import type { FileRecord, FilesStore } from 'temenos'
import type { DrizzleClient } from './plugin'

/**
 * The table that records every file `storage.put` keeps: its key, size, type, owner and flags. Spread
 * it into your schema, generate a migration, and pass it to `drizzle(db, { files })`. It also lets
 * Temenos JS find files that were stored but never kept (a transaction that rolled back) and delete
 * them after 24 hours.
 *
 * @example
 * // src/database/schema.ts
 * export const files = filesTable()
 *
 * // src/app.ts
 * createApp().use(drizzle(db, { files }))
 *
 * // all of a member's files
 * db.select().from(files).where(and(eq(files.ownerType, 'member'), eq(files.ownerId, id)))
 */
export function filesTable(name = 'files') {
  return pgTable(
    name,
    {
      key: text('key').primaryKey(),
      size: bigint('size', { mode: 'number' }).notNull(),
      contentType: text('content_type').notNull(),
      private: boolean('private').notNull().default(true),
      pii: boolean('pii').notNull().default(false),
      ownerType: text('owner_type'),
      ownerId: text('owner_id'),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
      /** Null until the file's transaction committed or `storage.keep()` was called. */
      confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    },
    (table) => [
      index(`${name}_owner_idx`).on(table.ownerType, table.ownerId),
      index(`${name}_pending_idx`).on(table.createdAt).where(sql`${table.confirmedAt} is null`),
    ],
  )
}

/** The files table's type, whatever its name. */
export type FilesTable = ReturnType<typeof filesTable>

/** The store `storage` uses: plain SQL on the files table. */
export function filesStore(db: DrizzleClient, table: FilesTable): FilesStore {
  const t = sql.identifier(getTableName(table))
  return {
    async record(file: FileRecord) {
      await db.execute(
        sql`insert into ${t} (key, size, content_type, private, pii, owner_type, owner_id)
            values (${file.key}, ${file.size}, ${file.contentType}, ${file.private}, ${file.pii},
                    ${file.owner?.type ?? null}, ${file.owner?.id ?? null})
            on conflict (key) do nothing`,
      )
    },
    async confirm(keys) {
      if (keys.length === 0) return
      const list: SQL = sql.join(
        keys.map((key) => sql`${key}`),
        sql`, `,
      )
      await db.execute(
        sql`update ${t} set confirmed_at = now() where key in (${list}) and confirmed_at is null`,
      )
    },
    async remove(key) {
      await db.execute(sql`delete from ${t} where key = ${key}`)
    },
    async pending({ olderThan, limit }) {
      const result = await db.execute(
        sql`select key from ${t} where confirmed_at is null and created_at < ${olderThan.toISOString()}::timestamptz
            order by created_at limit ${limit}`,
      )
      const rows = Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])
      return (rows as { key: string }[]).map((r) => r.key)
    },
  }
}
