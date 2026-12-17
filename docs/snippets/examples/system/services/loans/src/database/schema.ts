import { inboxTable, outboxTable, sagaTable } from '@temenosjs/drizzle'

export * from '../modules/books/books.schema'
export * from '../modules/loans/loans.schema'

export const outboxEvents = outboxTable()
export const inboxMessages = inboxTable()
export const sagaRuns = sagaTable() // where sagas keep their progress, so a restart carries on
