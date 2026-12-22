import {
  datetime,
  index,
  int,
  json,
  mediumtext,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core'
import type { WebhookAttempt, WebhookDeliveryStatus, WebhookStore } from '../store'
import { createStore, mysql } from './store'

/**
 * The table of your customers' webhook endpoints (MySQL, MariaDB). Export it from your schema and generate a
 * migration. Signing secrets are stored encrypted.
 *
 * @example
 * // src/database/schema.ts
 * export const webhookEndpointRows = webhookEndpointTable()
 * export const webhookDeliveryRows = webhookDeliveryTable()
 */
export function webhookEndpointTable(name = 'webhook_endpoints') {
  return mysqlTable(
    name,
    {
      id: varchar('id', { length: 64 }).primaryKey(),
      owner: varchar('owner', { length: 255 }).notNull(),
      url: text('url').notNull(),
      description: text('description'),
      events: json('events').$type<string[]>().notNull(),
      secret: text('secret').notNull(),
      previousSecret: text('previous_secret'),
      previousSecretUntil: datetime('previous_secret_until', { fsp: 3 }),
      disabledAt: datetime('disabled_at', { fsp: 3 }),
      disabledReason: text('disabled_reason'),
      failingSince: datetime('failing_since', { fsp: 3 }),
      createdAt: datetime('created_at', { fsp: 3 }).notNull(),
      updatedAt: datetime('updated_at', { fsp: 3 }).notNull(),
    },
    (table) => [index(`${name}_owner_idx`).on(table.owner)],
  )
}

/** The delivery log and queue (MySQL, MariaDB): one row per event and endpoint, deleted after `keepFor`. */
export function webhookDeliveryTable(name = 'webhook_deliveries') {
  return mysqlTable(
    name,
    {
      id: varchar('id', { length: 64 }).primaryKey(),
      endpointId: varchar('endpoint_id', { length: 64 }).notNull(),
      owner: varchar('owner', { length: 255 }).notNull(),
      messageId: varchar('message_id', { length: 64 }).notNull(),
      eventType: varchar('event_type', { length: 255 }).notNull(),
      body: mediumtext('body').notNull(),
      status: varchar('status', { length: 16 }).$type<WebhookDeliveryStatus>().notNull(),
      attempts: int('attempts').notNull(),
      nextAttemptAt: datetime('next_attempt_at', { fsp: 3 }),
      lockedBy: varchar('locked_by', { length: 64 }),
      lockedUntil: datetime('locked_until', { fsp: 3 }),
      log: json('log').$type<WebhookAttempt[]>().notNull(),
      createdAt: datetime('created_at', { fsp: 3 }).notNull(),
      finishedAt: datetime('finished_at', { fsp: 3 }),
    },
    (table) => [
      index(`${name}_due_idx`).on(table.status, table.nextAttemptAt),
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
 * Keeps endpoints and deliveries in your database (MySQL, MariaDB), for `webhooks({ store })`. Pass the `db`
 * you wrapped with `database()`, so what you do inside `transaction()` is part of it.
 *
 * @example
 * drizzleWebhookStore(db, { endpoints: webhookEndpointRows, deliveries: webhookDeliveryRows })
 */
export function drizzleWebhookStore(db: object, tables: WebhookTables): WebhookStore {
  return createStore(db, tables.endpoints, tables.deliveries, mysql)
}
