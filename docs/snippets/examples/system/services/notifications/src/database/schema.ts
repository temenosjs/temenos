import { inboxTable, outboxTable } from '@temenosjs/drizzle'

export * from '../modules/notices/notices.schema'

export const outboxEvents = outboxTable()
export const inboxMessages = inboxTable()
