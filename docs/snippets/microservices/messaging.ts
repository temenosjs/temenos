import { Database as Sqlite } from 'bun:sqlite'
import { drizzle, inboxTable, outboxTable } from '@temenosjs/drizzle/sqlite'
import { drizzle as sqliteClient } from 'drizzle-orm/bun-sqlite'
import { createApp, emit, event, on, routes, t, transaction } from 'temenos'

// #region contract
// packages/contracts/src/events/loans.events.ts: shared by every service of the system
export const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String(), dueAt: t.String() }),
  { version: 1 },
)
// #endregion contract

// #region ordered
// each service handles the messages of one loan one at a time, in the order they were published
export const LoanStatusChanged = event(
  'loans.loan-status-changed',
  t.Object({ loanId: t.String(), status: t.Union([t.Literal('opened'), t.Literal('returned')]) }),
  { version: 1, ordered: true }, // ordered by loanId, the first id field; or ordered: 'memberId'
)
// #endregion ordered

// #region tables
// src/database/schema.ts of each service
export const outboxEvents = outboxTable()
export const inboxMessages = inboxTable()
// #endregion tables

function storage() {
  const file = new Sqlite(':memory:')
  file.run(`create table outbox_events (id text primary key, name text not null, payload text not null,
    request_id text, user_id text, created_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)),
    attempts integer not null default 0, next_attempt_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)),
    locked_until integer, delivered_at integer, failed_at integer, last_error text, done text not null default '[]')`)
  file.run(`create table inbox_messages (consumer text not null, id text not null,
    handled_at integer not null default (cast(unixepoch('subsec') * 1000 as integer)), primary key (consumer, id))`)
  return sqliteClient(file)
}

// #region emit
// services/loans: emit inside the transaction that writes the loan
export const loanRoutes = routes('/loans').post(
  '/',
  ({ body, user }) =>
    transaction(async () => {
      const loanId = crypto.randomUUID() // the insert of the loan goes here
      emit(LoanOpened, { loanId, memberId: user.id, dueAt: body.dueAt })
      return { loanId }
    }),
  { body: t.Object({ dueAt: t.String() }) },
)
// #endregion emit

export const notices: string[] = []

// #region on
// services/notifications: the same `on` as in a monolith
export const loanNotices = on(LoanOpened, async function sendLoanNotice({ memberId, dueAt }) {
  notices.push(`${memberId}: due ${dueAt}`) // send the mail here
})
// #endregion on

// #region apps
// each service's src/app.ts: its own database with the two tables, and the broker plugin
export const loans = createApp({ service: { name: 'loans' } })
  .use(drizzle(storage(), { outbox: outboxEvents, inbox: inboxMessages }))
  .use(loanRoutes)

export const notifications = createApp({ service: { name: 'notifications' } })
  .use(drizzle(storage(), { outbox: outboxEvents, inbox: inboxMessages }))
  .use(loanNotices)
// #endregion apps
