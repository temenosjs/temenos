import { type SQL, sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { NotificationStore } from 'temenos'
import { type NotificationTableSet, notificationStore, onConflict } from '../notifications-data'
import { type Executor, rowsOf } from './rows'

/**
 * The tables behind `notify()` (SQLite): what people were sent, the settings they chose, and the
 * browsers and phones that get push notifications. Export them from your schema under these names,
 * generate a migration, and pass the schema to `drizzle(db, { notifications })`. Times are
 * milliseconds since the epoch.
 *
 * @example
 * // src/database/schema.ts
 * export const { notifications, notificationPreferences, pushDevices } = notificationTables()
 */
export function notificationTables() {
  const time = (name: string) => integer(name, { mode: 'timestamp_ms' })
  return {
    notifications: sqliteTable(
      'notifications',
      {
        id: text('id').primaryKey(),
        userId: text('user_id').notNull(),
        /** The tenant it was sent in, or null. */
        tenantId: text('tenant_id'),
        type: text('type').notNull(),
        title: text('title').notNull(),
        body: text('body'),
        url: text('url'),
        data: text('data', { mode: 'json' }).notNull(),
        /** False for a row that only remembers its key (`notify(…, { key })`). */
        inApp: integer('in_app', { mode: 'boolean' }).notNull(),
        dedupeKey: text('dedupe_key'),
        readAt: time('read_at'),
        createdAt: time('created_at').notNull(),
      },
      (table) => [
        index('notifications_user_idx').on(table.userId, table.id),
        index('notifications_created_idx').on(table.createdAt),
        uniqueIndex('notifications_key_idx').on(table.userId, table.dedupeKey),
      ],
    ),
    notificationPreferences: sqliteTable(
      'notification_preferences',
      {
        userId: text('user_id').notNull(),
        category: text('category').notNull(),
        channel: text('channel').notNull(),
        enabled: integer('enabled', { mode: 'boolean' }).notNull(),
        updatedAt: time('updated_at').notNull(),
      },
      (table) => [primaryKey({ columns: [table.userId, table.category, table.channel] })],
    ),
    pushDevices: sqliteTable(
      'push_devices',
      {
        id: text('id').primaryKey(),
        userId: text('user_id').notNull(),
        platform: text('platform').notNull(),
        token: text('token').notNull(),
        subscriptionKeys: text('subscription_keys', { mode: 'json' }),
        updatedAt: time('updated_at').notNull(),
      },
      (table) => [index('push_devices_user_idx').on(table.userId)],
    ),
  }
}

type Tables = ReturnType<typeof notificationTables>
/** What `notificationTables()` returns: your schema can be passed as it is. */
export type NotificationTables = NotificationTableSet<
  Tables['notifications'],
  Tables['notificationPreferences'],
  Tables['pushDevices']
>

/** Where `notify()` keeps everything on SQLite. */
export function sqliteNotifications(db: Executor, tables: NotificationTables): NotificationStore {
  const rows = async (tx: unknown, query: SQL) =>
    rowsOf(await ((tx as Executor | undefined) ?? db).all(query))
  return notificationStore(
    {
      rows,
      touched: async (tx, query) => (await rows(tx, sql`${query} returning 1 as one`)).length,
      insertNew: async (tx, into, values) =>
        (await rows(tx, onConflict.insertNew(into, values))).map((r) => String(r.id)),
      replace: onConflict.replace,
      date: (value) => sql`${value ? value.getTime() : null}`,
      json: (value) => sql`${JSON.stringify(value)}`,
      bool: (value) => (value ? sql`1` : sql`0`),
      readDate: (column) => sql`${sql.identifier(column)}`,
    },
    tables,
  )
}
