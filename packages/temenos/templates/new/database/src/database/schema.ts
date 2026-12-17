// @if service=yes
// @if database=postgres
import { inboxTable, outboxTable, sagaTable } from '@temenosjs/drizzle'
// @end
// @if database=mysql
import { inboxTable, outboxTable, sagaTable } from '@temenosjs/drizzle/mysql'
// @end
// @if database=sqlite
import { inboxTable, outboxTable, sagaTable } from '@temenosjs/drizzle/sqlite'
// @end

// @end
// Every module's tables are re-exported here, so the database client knows them all.
// @if auth=better-auth
export * from '../auth/schema'
// @else
// @if service=no
export {}
// @end
// @end
// @if service=yes

// Messaging between services: events and commands wait in the outbox until the broker has them,
// the inbox makes sure each message is handled once, and sagas keep their progress here.
export const outboxEvents = outboxTable()
export const inboxMessages = inboxTable()
export const sagaRuns = sagaTable()
// @end
