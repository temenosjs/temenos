// packages/contracts/src/index.ts: the messages that cross services, shared by all of them.
// Only events and commands live here, never tables or code: each service owns its own data.
import { command, event, t } from 'temenos'

// #region events
// Something happened. The owner emits it; any service may react with on().
export const MemberJoined = event(
  'members.member-joined',
  t.Object({
    memberId: t.String(),
    name: t.String(),
    email: t.String({ pii: true }), // never written to logs
  }),
  { version: 1 },
)

export const BookAdded = event(
  'catalog.book-added',
  t.Object({ bookId: t.String(), title: t.String(), author: t.String() }),
  { version: 1 },
)

export const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String(), bookId: t.String(), dueOn: t.String() }),
  { version: 1 },
)

export const LoanReturned = event(
  'loans.loan-returned',
  t.Object({ loanId: t.String(), memberId: t.String(), bookId: t.String(), daysLate: t.Integer() }),
  { version: 1 },
)
// #endregion events

// #region commands
// A request to one service, its owner. Any service sends it; only the owner handles it.
export const ReserveCopy = command('catalog.reserve-copy', t.Object({ bookId: t.String() }), {
  owner: 'catalog',
  version: 1,
})

export const ReleaseCopy = command('catalog.release-copy', t.Object({ bookId: t.String() }), {
  owner: 'catalog',
  version: 1,
})

export const ChargeLateFine = command(
  'members.charge-late-fine',
  t.Object({ memberId: t.String(), loanId: t.String(), amount: t.Integer() }),
  { owner: 'members', version: 1 },
)
// #endregion commands

// #region replies
// The catalog's answers to ReserveCopy: the borrow saga waits for one of them.
export const CopyReserved = event('catalog.copy-reserved', t.Object({ bookId: t.String() }), {
  version: 1,
})

export const NoCopyLeft = event('catalog.no-copy-left', t.Object({ bookId: t.String() }), {
  version: 1,
})
// #endregion replies
