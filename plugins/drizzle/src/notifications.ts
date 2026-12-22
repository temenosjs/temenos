import { type SQL, sql } from 'drizzle-orm'
import {
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import type { NotificationStore } from 'temenos'
import { type NotificationTableSet, notificationStore, onConflict } from './notifications-data'
import type { DrizzleClient } from './plugin'

/**
 * The tables behind `notify()`: what people were sent, the settings they chose, and the browsers
 * and phones that get push notifications. Export them from your schema under these names, generate
 * a migration, and pass the schema to `drizzle(db, { notifications })`.
 *
 * @example
 * // src/database/schema.ts
 * export const { notifications, notificationPreferences, pushDevices } = notificationTables()
 *
 * // src/app.ts
 * import * as schema from './database/schema'
 *
 * createApp().use(drizzle(db, { notifications: schema }))
 */
export function notificationTables() {
  const time = (name: string) => timestamp(name, { withTimezone: true })
  return {
    notifications: pgTable(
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
        data: jsonb('data').notNull(),
        /** False for a row that only remembers its key (`notify(…, { key })`). */
        inApp: boolean('in_app').notNull(),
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
    notificationPreferences: pgTable(
      'notification_preferences',
      {
        userId: text('user_id').notNull(),
        category: text('category').notNull(),
        channel: text('channel').notNull(),
        enabled: boolean('enabled').notNull(),
        updatedAt: time('updated_at').notNull(),
      },
      (table) => [primaryKey({ columns: [table.userId, table.category, table.channel] })],
    ),
    pushDevices: pgTable(
      'push_devices',
      {
        id: text('id').primaryKey(),
        userId: text('user_id').notNull(),
        platform: text('platform').notNull(),
        token: text('token').notNull(),
        subscriptionKeys: jsonb('subscription_keys'),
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

type Executor = { execute(query: SQL): PromiseLike<unknown> }

const rowsOf = (result: unknown): Record<string, unknown>[] => {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  const rows = (result as { rows?: unknown } | null)?.rows
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []
}

/** Where `notify()` keeps everything on Postgres. */
export function postgresNotifications(
  db: DrizzleClient,
  tables: NotificationTables,
): NotificationStore {
  const rows = async (tx: unknown, query: SQL) =>
    rowsOf(await ((tx as Executor | undefined) ?? db).execute(query))
  return notificationStore(
    {
      rows,
      touched: async (tx, query) => (await rows(tx, sql`${query} returning 1 as one`)).length,
      insertNew: async (tx, into, values) =>
        (await rows(tx, onConflict.insertNew(into, values))).map((r) => String(r.id)),
      replace: onConflict.replace,
      date: (value) => sql`${value ? value.toISOString() : null}::timestamptz`,
      json: (value) => sql`${JSON.stringify(value)}::text::jsonb`,
      bool: (value) => (value ? sql`true` : sql`false`),
      readDate: (column) => sql`(extract(epoch from ${sql.identifier(column)}) * 1000)::float8`,
    },
    tables,
  )
}
