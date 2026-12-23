# Microservices from the start

This page is for you if you have built an app but never a system of services. It explains the
ideas in plain words, with the library example all the way through: books, members, loans and
fines. When you have read it, [build the example system](/guides/example-system) step by step, and
keep [the microservices reference](/guides/microservices) for the details.

## Start with modules, not services

Every Temenos JS app is already split into **modules**: `books`, `loans`, `fines`. Each has a
service file with its rules. When one module needs another, it imports that module's service and
calls it, like any function:

```ts
// src/modules/books/books.service.ts
export const bookService = {
  async get(id: string) {
    const [book] = await db.select().from(books).where(eq(books.id, id))
    if (!book) throw BookError.NOT_FOUND()
    return book
  },
}

// src/modules/loans/loans.service.ts
import { bookService } from '../books/books.service'

export const loanService = {
  async borrow(memberId: string, bookId: string) {
    const book = await bookService.get(bookId) // a plain function call, typed
    // ... the loan rules
  },
}
```

There is nothing to register or inject: a service is a plain object you import. Keep one rule:
**a module uses another module's service, never its tables or its routes.** A module that follows
it can later become a service of its own with little change, because everything it needs from the
others already goes through one door.

One app with clean modules is the right choice for most projects. It is one thing to run, test and
deploy, one database, and one transaction can change data of several modules at once.

## When a module becomes a service

A **service** is a module that runs as its own app, in its own process, with its own database.
Make one when a module needs something the rest of the app does not:

- **Its own pace.** A team wants to release it ten times a day without redeploying the rest.
- **Its own scale.** Searching the catalogue gets a hundred times more traffic than paying a fine.
- **Its own failure.** If sending notifications breaks, borrowing should keep working.

The price: the services talk over the network, which can be slow or down, and no transaction spans
two databases. Most of what makes microservices hard comes from those two facts, and most of what
Temenos JS adds is there to handle them for you.

```
                ┌──────────┐
  browser ───▶  │ gateway  │  one address, checks the login once
                └────┬─────┘
       ┌─────────────┼─────────────┐
       ▼             ▼             ▼
  ┌─────────┐   ┌─────────┐   ┌─────────┐        ┌───────────────┐
  │ catalog │   │ members │   │  loans  │        │ notifications │
  └────┬────┘   └────┬────┘   └────┬────┘        └───────┬───────┘
       │db           │db           │db                   │db
       └─────────────┴──── broker ─┴─────────────────────┘
                   events and commands go through here
```

## Each service owns its data

Every service has its own database, and no other service reads it. The loans service cannot join
on the catalog's `books` table, because it is not there. That is what lets a service change its
tables, or move to another server, without asking anyone.

So how does loans show a book's title? Two ways, covered below: it **asks** the catalog when it
needs to (a call), or it **keeps a copy** of the titles, updated whenever the catalog says a book
was added (a read model).

## Four ways services work together

| Way | What it is | Use it when | In Temenos JS |
|---|---|---|---|
| **Call** | One service asks another over HTTP and waits for the answer | You need the answer now: "may this member borrow?" | `service<App>('members')`, typed like a test client |
| **Event** | A service says something happened; anyone may react, nobody is waited for | Others should react: "a loan was opened", so send a mail | `emit(LoanOpened, ...)` in one service, `on(LoanOpened, ...)` in others |
| **Command** | A service asks exactly one other service to do something, without waiting | The work belongs to someone else: "charge this late fine" | `send(ChargeLateFine, ...)`, `handle(ChargeLateFine, ...)` in its owner |
| **Saga** | Several steps across services, undone in reverse if one fails | "Borrow" means: check the member, take a copy off the shelf, open the loan | `defineSaga('borrow-book').step(...)` |

### A call: typed, with a timeout

```ts
// services/loans/src/clients.ts
import { service } from 'temenos/services'
import type { App as MembersApp } from '@library/members' // only the type, no code

export const members = service<MembersApp>('members')

// anywhere in the loans service
const { data, error } = await members.internal.members({ id: memberId }).standing.get()
if (error) throw error // members is down or slow: the caller gets a clear 503
```

Your editor knows every route of the members service and the shape of its answers. Underneath,
each call has a timeout, retries safe requests, stops calling a service that keeps failing (a
circuit breaker), and carries a signed token that names the calling service and the user it acts
for. You write none of that.

### An event: say what happened

Events and commands are declared once, in a shared `contracts` package, so every service agrees on
their shape:

```ts
// packages/contracts/src/index.ts
export const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String(), bookId: t.String(), dueOn: t.String() }),
  { version: 1 },
)

// services/loans: inside the transaction that writes the loan
emit(LoanOpened, { loanId, memberId, bookId, dueOn })

// services/notifications
export const sendDueDate = on(LoanOpened, async function sendDueDate({ memberId, dueOn }) {
  // send the mail
})
```

The loans service does not know who listens, and does not wait for them. Tomorrow a statistics
service can listen too, without a change to loans.

### A command: ask one service to do its job

```ts
export const ChargeLateFine = command(
  'members.charge-late-fine',
  t.Object({ memberId: t.String(), loanId: t.String(), amount: t.Integer() }),
  { owner: 'members', version: 1 },
)

send(ChargeLateFine, { memberId, loanId, amount: 150 }) // in loans
handle(ChargeLateFine, async (fine) => fineService.charge(fine)) // in members, and only there
```

### A saga: steps that can be undone

Borrowing touches three services, and there is no transaction across them. A saga runs the steps
in order and remembers how far it got. If a step fails for good, it runs the `undo` of the steps
that finished, newest first: a copy taken off the shelf is put back.

```ts
export const BorrowBook = defineSaga('borrow-book', { input: BorrowInput, timeout: '1m' })
  .step('check-member', { run: (input, ctx) => /* call members, ctx.fail() if not allowed */ })
  .step('reserve-copy', {
    run: ({ bookId }) => send(ReserveCopy, { bookId }),
    waitFor: CopyReserved, // the catalog's answer
    failOn: NoCopyLeft,
    undo: ({ bookId }) => send(ReleaseCopy, { bookId }),
  })
  .step('open-loan', { run: ({ memberId, bookId }) => loanService.open(memberId, bookId) })
```

## What can go wrong, and what Temenos JS does about it

| What happens | Without care | What Temenos JS does |
|---|---|---|
| The loan is saved, then the process crashes before the event is sent | Notifications never hears about the loan | **Outbox.** `emit` writes the event into the same transaction as the loan. It is sent after the commit, and retried until the broker takes it. |
| The broker delivers a message twice (it will, sometimes) | Two mails, two fines | **Inbox.** Each service records the messages it handled, in the same transaction as its own work, and skips a repeat. |
| A listener throws (a bug, the mail provider is down) | The message is lost | **Retries, then dead letters.** It is retried with growing waits; after 5 tries it is parked for a person: `tmn dlq list`, `tmn dlq retry 42`. |
| A service is down or slow | Every request hangs | **Timeouts and a circuit breaker.** A call gives up after 3 seconds; after repeated failures the breaker answers `503` at once until the service recovers. |
| A process crashes in the middle of a saga | A copy stays reserved for ever | **Stored sagas.** Progress is saved after every step; another instance carries on, or undoes. |
| The database of a service goes down for a minute | Every message fails 5 times and lands in the dead-letter queue | **Pause.** The service stops taking messages until its database answers again; they wait in the broker. |
| A flood of messages arrives | Message handlers take every database connection, and requests wait | **Concurrency.** An instance handles at most 5 messages at once (`service: { concurrency }`); the rest wait in the broker. |
| The end client gives up while a chain of calls is still running | Each service keeps working, and retrying, for nobody | **Deadlines.** Each call gets only the time its request has left, and tells the next service. |
| One tenant's request calls another service | The other service does not know the tenant and reads the wrong rows | **The tenant travels.** It goes, signed, with every call and message. |
| Someone calls an internal route from the internet | Anyone can ask for any member's standing | **Service tokens.** `internal: true` routes refuse calls without a valid token signed with the system's secret. The gateway never forwards to them. |

Two habits are still yours:

- **Make handlers safe to repeat.** Write `insert ... on conflict do nothing`, not "insert and hope".
  The inbox prevents most repeats; a crash at the wrong moment can still cause one.
- **Expect copies to lag.** After the catalog adds a book, loans learns about it a moment later.
  Show "title unknown" for that moment rather than failing.

## Words you will meet

| Word | Meaning |
|---|---|
| Service | One app of the system, with a name, a port and its own database |
| System | All the services together, in one repository with a `temenos.workspace.ts` |
| Contract | An event or command in the shared `contracts` package, with a version |
| Broker | The post office for events and commands: Postgres (`@temenosjs/broker-postgres`) or NATS (`@temenosjs/nats`) |
| Outbox, inbox | Two tables in each service's database that make delivery reliable |
| Read model | A service's own copy of another service's data, kept up to date from its events |
| Saga | A workflow across services that undoes its finished steps when a later one fails |
| Gateway | The one public address in front of the services |
| Dead letter | A message a service gave up on after its retries, kept for a person to look at |

## Next

- [Example: a library system of services](/guides/example-system): build five services that use
  all of the above, run them, test them, deploy them
- [Example: split an app into services](/guides/example-microservices): move one module of an
  existing app into its own service
- [Microservices reference](/guides/microservices): every option and default
