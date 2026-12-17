import { inboxTable, outboxTable } from '@temenosjs/drizzle'

export * from '../modules/fines/fines.schema'
export * from '../modules/members/members.schema'

export const outboxEvents = outboxTable()
export const inboxMessages = inboxTable()
