// #region outbox
// src/database/schema.ts: the outbox table sits next to your modules' tables
import { outboxTable } from '@temenosjs/drizzle'

// events are stored with your data, delivered after the commit, and retried if a listener fails
export const outboxEvents = outboxTable()
// #endregion outbox

export * from '../../../library/src/modules/books/books.schema'
export * from '../modules/fines/fines.schema'
export * from '../modules/loans/loans.schema'
