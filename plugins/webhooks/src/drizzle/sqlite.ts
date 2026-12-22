import { sql } from 'drizzle-orm'
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { WebhookAttempt, WebhookDeliveryStatus, WebhookStore } from '../store'
import { createStore, returning } from './store'

/**
 * The table of your customers' webhook endpoints (SQLite). Export it from your schema and generate a
 * migration. Signing secrets are stored encrypted.
 *
 * @example
 * // src/database/schema.ts
 * export const webhookEndpointRows = webhookEndpointTable()
 * export const webhookDeliveryRows = webhookDeliveryTable()
 */
export function webhookEndpointTable(name = 'webhook_endpoints') {
  return sqliteTable(
    name,
    {
      id: text('id').primaryKey(),
      owner: text('owner').notNull(),
      url: text('url').notNull(),
      description: text('description'),
      events: text('events', { mode: 'json' }).$type<string[]>().notNull(),
      secret: text('secret').notNull(),
      previousSecret: text('previous_secret'),
      previousSecretUntil: integer('previous_secret_until', { mode: 'timestamp_ms' }),
      disabledAt: integer('disabled_at', { mode: 'timestamp_ms' }),
      disabledReason: text('disabled_reason'),
      failingSince: integer('failing_since', { mode: 'timestamp_ms' }),
      createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
      updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    },
    (table) => [index(`${name}_owner_idx`).on(table.owner)],
  )
}

/** The delivery log and queue (SQLite): one row per event and endpoint, deleted after `keepFor`. */
export function webhookDeliveryTable(name = 'webhook_deliveries') {
  return sqliteTable(
    name,
    {
      id: text('id').primaryKey(),
      endpointId: text('endpoint_id').notNull(),
      owner: text('owner').notNull(),
      messageId: text('message_id').notNull(),
      eventType: text('event_type').notNull(),
      body: text('body').notNull(),
      status: text('status').$type<WebhookDeliveryStatus>().notNull(),
      attempts: integer('attempts').notNull(),
      nextAttemptAt: integer('next_attempt_at', { mode: 'timestamp_ms' }),
      lockedBy: text('locked_by'),
      lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
      log: text('log', { mode: 'json' }).$type<WebhookAttempt[]>().notNull(),
      createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
      finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
    },
    (table) => [
      // only what still has to be sent is in it, however long the log is
      index(`${name}_due_idx`).on(table.nextAttemptAt).where(sql`${table.status} = 'pending'`),
      index(`${name}_endpoint_idx`).on(table.endpointId, table.createdAt),
      index(`${name}_owner_idx`).on(table.owner, table.createdAt),
      index(`${name}_created_idx`).on(table.createdAt),
    ],
  )
}

/** The tables `drizzleWebhookStore` uses. */
export interface WebhookTables {
  endpoints: ReturnType<typeof webhookEndpointTable>
  deliveries: ReturnType<typeof webhookDeliveryTable>
}

/**
 * Keeps endpoints and deliveries in your database (SQLite), for `webhooks({ store })`. Pass the `db`
 * you wrapped with `database()`, so what you do inside `transaction()` is part of it.
 *
 * @example
 * drizzleWebhookStore(db, { endpoints: webhookEndpointRows, deliveries: webhookDeliveryRows })
 */
export function drizzleWebhookStore(db: object, tables: WebhookTables): WebhookStore {
  return createStore(db, tables.endpoints, tables.deliveries, returning)
}
