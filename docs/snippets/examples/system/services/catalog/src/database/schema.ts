// #region schema
// services/<name>/src/database/schema.ts: the module tables, plus the tables that make messaging reliable
import { inboxTable, outboxTable } from '@temenosjs/drizzle'

export * from '../modules/books/books.schema'

export const outboxEvents = outboxTable() // events and commands wait here until the broker has them
export const inboxMessages = inboxTable() // messages already handled, so a repeat is skipped
// #endregion schema
