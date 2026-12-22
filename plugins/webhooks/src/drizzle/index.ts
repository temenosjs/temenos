import { sql } from 'drizzle-orm'
import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import type { WebhookAttempt, WebhookDeliveryStatus, WebhookStore } from '../store'
import { createStore, returning } from './store'

/**
 * The table of your customers' webhook endpoints. Export it from your schema and generate a
 * migration. Signing secrets are stored encrypted.
 *
 * @example
 * // src/database/schema.ts
 * export const webhookEndpointRows = webhookEndpointTable()
 * export const webhookDeliveryRows = webhookDeliveryTable()
 */
export function webhookEndpointTable(name = 'webhook_endpoints') {
  return pgTable(
    name,
    {
      id: text('id').primaryKey(),
      owner: text('owner').notNull(),
      url: text('url').notNull(),
      description: text('description'),
      events: jsonb('events').$type<string[]>().notNull(),
      secret: text('secret').notNull(),
      previousSecret: text('previous_secret'),
      previousSecretUntil: timestamp('previous_secret_until', { withTimezone: true }),
      disabledAt: timestamp('disabled_at', { withTimezone: true }),
      disabledReason: text('disabled_reason'),
      failingSince: timestamp('failing_since', { withTimezone: true }),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    },
    (table) => [index(`${name}_owner_idx`).on(table.owner)],
  )
}

/** The delivery log and queue: one row per event and endpoint, deleted after `keepFor`. */
export function webhookDeliveryTable(name = 'webhook_deliveries') {
  return pgTable(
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
      nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
      lockedBy: text('locked_by'),
      lockedUntil: timestamp('locked_until', { withTimezone: true }),
      log: jsonb('log').$type<WebhookAttempt[]>().notNull(),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
      finishedAt: timestamp('finished_at', { withTimezone: true }),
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
 * Keeps endpoints and deliveries in your database, for `webhooks({ store })`. Pass the `db`
 * you wrapped with `database()`, so what you do inside `transaction()` is part of it.
 *
 * @example
 * drizzleWebhookStore(db, { endpoints: webhookEndpointRows, deliveries: webhookDeliveryRows })
 */
export function drizzleWebhookStore(db: object, tables: WebhookTables): WebhookStore {
  return createStore(db, tables.endpoints, tables.deliveries, returning)
}
