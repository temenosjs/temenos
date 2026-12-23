# Example: a library system of services

You will build a library as five services that work together: people browse books, sign in,
borrow a book, return it late and get fined, and get a mail at each step. Along the way you use
every part of Temenos JS for services: typed calls, events, commands, a saga, a read model, the
gateway, system tests with failures, and a deploy file. New to services? Read
[Microservices from the start](/guides/microservices-start) first; it explains the ideas this page
puts to work.

| | |
|---|---|
| You build | A gateway and four services: catalog, members, loans, notifications |
| You use | `tmn new system`, `service<App>()`, `emit`/`on`, `send`/`handle`, `defineSaga`, `readModel`, `@temenosjs/gateway`, `testSystem`, `tmn gen infra` |
| You need | Bun, and one Postgres server (each service gets its own database on it) |
| Time | About an hour |

## What each service does

| Service | Owns | Others use it by |
|---|---|---|
| **gateway** | Nothing; it is the one public address | Every request from outside goes through it |
| **catalog** | Books and how many copies are on the shelf | Commands `ReserveCopy`, `ReleaseCopy`; event `BookAdded` |
| **members** | Members, sign-in, fines | A call to `/internal/members/:id/standing`; command `ChargeLateFine`; event `MemberJoined` |
| **loans** | Loans, the borrow saga, a copy of book titles | Events `LoanOpened`, `LoanReturned` |
| **notifications** | A copy of members' names and emails | Nothing; it only listens and sends mail |

Borrowing a book, from the member's click to the mail:

```
member ─POST /lending/loans─▶ gateway ─▶ loans: start the borrow-book saga, answer 202
  saga step 1  check-member   loans ──call──▶ members  "may this member borrow?"
  saga step 2  reserve-copy   loans ──ReserveCopy──▶ catalog ──CopyReserved──▶ loans
  saga step 3  open-loan      loans saves the loan and emits LoanOpened
                                            └──▶ notifications mails the due date
```

## 1. Create the system

```bash
bunx temenos new system library
cd library
bunx tmn gen service gateway --port 3000 --database none --auth jwt --queue none --yes
bunx tmn gen service catalog --database postgres --auth none --queue none --yes
bunx tmn gen service members --database postgres --auth none --queue none --yes
bunx tmn gen service loans --database postgres --auth none --queue none --yes
bunx tmn gen service notifications --database postgres --auth none --queue none --yes
```

`tmn new system` writes the root: a `package.json` with workspaces, a `packages/contracts`
package and `temenos.workspace.ts`. Each `tmn gen service` writes a whole Temenos JS app in
`services/<name>` and adds it to the workspace with the next free port:

```ts include=snippets/examples/system/temenos.workspace.ts#workspace
```

Only the gateway and members check logins. The other services get the user from the gateway,
inside a signed service token, so they need no auth plugin.

Each service needs two more packages: the broker, and the shared contracts. Add them to every
service's `package.json` except the gateway's, then install:

```json
"@library/contracts": "workspace:*",
"@temenosjs/broker-postgres": "^1"
```

The gateway needs `"@temenosjs/gateway": "^1"`, members needs `"@temenosjs/jwt": "^1"`, and loans
also `"@library/members": "workspace:*"` (for the members service's types). Then `bun install`
at the root.

## 2. The contracts

The contracts package is the only code services share: the events and commands that cross
between them, each with a version. Never tables, never services' own code.

```ts include=snippets/examples/system/packages/contracts/src/index.ts#events
```

An **event** says something happened: its owner emits it, and any service may react. A
**command** asks one service, its owner, to do something:

```ts include=snippets/examples/system/packages/contracts/src/index.ts#commands
```

The catalog answers `ReserveCopy` with one of two events, which the borrow saga waits for:

```ts include=snippets/examples/system/packages/contracts/src/index.ts#replies
```

## 3. What every service has

Every service reads the same three variables, plus its own:

```ts include=snippets/examples/system/services/catalog/src/config/env.ts#env
```

Every service's database gets two tables that make messaging reliable. Loans adds a third for its
saga:

```ts include=snippets/examples/system/services/catalog/src/database/schema.ts#schema
```

- **Outbox.** `emit` and `send` write the message here, in the same transaction as your data.
  It is handed to the broker after the commit, and retried until the broker takes it. A rolled-back
  transaction sends nothing; a crash after the commit loses nothing.
- **Inbox.** Each listener records the messages it handled, so one delivered twice runs once.

## 4. The catalog

The catalog's own data, with `available` counting the copies on the shelf:

```ts include=snippets/examples/system/services/catalog/src/modules/books/books.schema.ts#schema
```

Its service: adding a book emits `BookAdded`, and reserving a copy answers with `CopyReserved` or
`NoCopyLeft`. Each runs in a transaction, so the change and its message go out together:

```ts include=snippets/examples/system/services/catalog/src/modules/books/books.service.ts#service
```

The commands it owns, and the event it reacts to, are listeners like `on` in a single app:

```ts include=snippets/examples/system/services/catalog/src/modules/books/books.service.ts#messages
```

Its routes are those of any app. Anyone may browse; only staff (`role: 'admin'`) add books:

```ts include=snippets/examples/system/services/catalog/src/modules/books/books.routes.ts#routes
```

The app puts it together: the database with its outbox and inbox, the broker, then the modules.

```ts include=snippets/examples/system/services/catalog/src/app.ts#app
```

## 5. Members: sign-in, standing and fines

Members signs people in. It holds the **private** half of a key pair; the gateway checks tokens
with the **public** half, which members publishes at `/.well-known/jwks.json`. So no other service
holds anything that could forge a login.

```ts include=snippets/examples/system/services/members/src/config/env.ts#key
```

```bash
openssl genpkey -algorithm ed25519   # put it in services/members/.env as one line, with \n for line breaks
```

The members service. Note `standing`: it uses the `fines` module of the same service by importing
`fineService`, as modules always do. Only between services do you need a call:

```ts include=snippets/examples/system/services/members/src/modules/members/members.service.ts#service
```

The routes. `/internal/members` is `internal: true`: only other services may call it, with a
valid service token. A browser gets `401`, the gateway never forwards to it, and it is left out of
`/docs`:

```ts include=snippets/examples/system/services/members/src/modules/members/members.routes.ts#routes
```

Members owns `ChargeLateFine`. Charging twice for the same loan adds nothing, because the loan id
is unique, so a command delivered twice is harmless:

```ts include=snippets/examples/system/services/members/src/modules/fines/fines.service.ts#service
```

```ts include=snippets/examples/system/services/members/src/app.ts#app
```

## 6. Loans: a call, a read model and a saga

### A typed client for members

```ts include=snippets/examples/system/services/loans/src/clients.ts#client
```

`service<MembersApp>('members')` is typed with the members service's `App`, so
`members.internal.members({ id }).standing.get()` autocompletes and `data` is
`{ canBorrow, unpaidFines }`. In development the address comes from `temenos.workspace.ts`; in
production from `MEMBERS_URL`.

### A copy of the book titles

Listing a member's loans shows titles, which the catalog owns. Calling the catalog for every list
would tie loans to the catalog being up. Instead loans keeps its own small copy, filled by
`BookAdded`:

```ts include=snippets/examples/system/services/loans/src/modules/books/books.schema.ts#table
```

```ts include=snippets/examples/system/services/loans/src/modules/books/books.service.ts#read-model
```

If the copy is ever wrong (a bug in the handler, a new column), `tmn replay book-titles --yes`
empties it and fills it again from the messages the broker keeps.

### The borrow saga

Borrowing changes data in three services, and no transaction spans them. The saga runs the steps
in order, keeps its progress in the `saga_runs` table, and when a step fails for good, undoes the
steps that finished, newest first:

```ts include=snippets/examples/system/services/loans/src/modules/loans/borrow.saga.ts#saga
```

- `ctx.fail(reason)` refuses at once. Throwing instead (members is down) retries the step with a
  growing wait, three more times, before the saga undoes.
- `waitFor` finds the catalog's answer on its own: the command and the event it causes carry the
  step's request id.
- The `undo` of `reserve-copy` puts the copy back if the loan cannot be opened, or if the catalog
  answers too late (`timeout`).

### Loans and returns

`open` is the saga's last step. `returnLoan` writes the return and, in the same transaction,
emits `LoanReturned` and, when the book is late, sends `ChargeLateFine` to members:

```ts include=snippets/examples/system/services/loans/src/modules/loans/loans.service.ts#service
```

Borrowing takes a moment, so `POST /loans` starts the saga and answers `202` with an id at once.
The app asks `GET /loans/borrowing/:id` until the answer is `lent` or `refused`:

```ts include=snippets/examples/system/services/loans/src/modules/loans/loans.routes.ts#routes
```

```ts include=snippets/examples/system/services/loans/src/app.ts#app
```

## 7. Notifications: a service that only listens

It keeps who to write to from `MemberJoined`, and mails on `LoanOpened` and late `LoanReturned`.
A listener that throws is retried, so a loan that arrives before its member's contact waits
until it can be sent:

```ts include=snippets/examples/system/services/notifications/src/modules/notices/notices.service.ts#listeners
```

```ts include=snippets/examples/system/services/notifications/src/app.ts#app
```

Without a mail plugin, development prints each mail in the log. Add one with `tmn add resend` or
`tmn add smtp` for production.

## 8. The gateway

One public address in front of the services. It checks each login once, with the members
service's public key, and passes the user on in the service token:

```ts include=snippets/examples/system/services/gateway/src/app.ts#app
```

In `services/gateway/src/config/env.ts` and its `.env.example`, replace the `JWT_SECRET` that
`tmn gen service` wrote with `MEMBERS_URL: t.String()`: the gateway verifies, it never signs.

| From outside | Goes to |
|---|---|
| `GET /catalog/books` | catalog, `GET /books` |
| `POST /members/accounts`, `POST /members/accounts/sessions` | members: join, sign in |
| `GET /members/fines` | members, the signed-in member's fines |
| `POST /lending/loans`, `GET /lending/loans/borrowing/:id` | loans: borrow, and its outcome |
| `POST /lending/loans/:id/return` | loans |
| `/members/internal/...`, `/<any>/health`, `/<any>/docs` | nowhere: `404` |

`GET /docs` on the gateway shows every service's routes under its prefix. A frontend gets one
typed client over the whole system with `SystemApp` (see [the gateway](/guides/microservices#the-gateway)).

## 9. Run it

Create a database for each service and one for the broker, then the tables:

```bash
createdb catalog; createdb members; createdb loans; createdb notifications; createdb broker
# in each of services/catalog, members, loans and notifications:
bunx tmn db generate && bunx tmn db migrate
```

Fill in each service's `.env` (`DATABASE_URL`, `BROKER_DATABASE_URL`, and `JWT_PRIVATE_KEY` for
members). Put `SERVICE_SECRET` in the root `.env`: `tmn dev --all` gives it to every service,
with each one's port and every other service's address (`MEMBERS_URL`, ...).

```bash
bunx tmn dev --all   # five services, one log
```

Then, in another terminal:

```bash
G=http://localhost:3000
curl -X POST $G/members/accounts -H 'content-type: application/json' \
  -d '{"name":"Asha","email":"asha@example.com","password":"correct horse battery"}'
curl -X POST $G/members/accounts/sessions -H 'content-type: application/json' \
  -d '{"email":"asha@example.com","password":"correct horse battery"}'
# {"token":"eyJhbGciOiJFZERTQSIs..."}   then: TOKEN=eyJ...
```

Make a staff account the same way and give it the role in its database
(`update members set role = 'admin' where email = 'staff@example.com'`), sign in as staff, and
add a book with `POST $G/catalog/books`. Then borrow it as Asha:

```bash
curl -X POST $G/lending/loans -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"bookId":"<the book id>"}'
# 202 {"id":"c24d…","status":"pending","loanId":null,"reason":null}
curl $G/lending/loans/borrowing/c24d… -H "authorization: Bearer $TOKEN"
# {"id":"c24d…","status":"lent","loanId":"a3a3…","reason":null}
curl $G/lending/loans -H "authorization: Bearer $TOKEN"
# [{"id":"a3a3…","bookId":"…","title":"Malgudi Days","dueOn":"2026-12-31","returnedAt":null}]
```

The log shows the saga's steps, the catalog taking the copy, and the notifications service
printing the mail, all with the same request id. `GET $G/catalog/books/<id>` now shows
`"available":0`. Return the book with `POST $G/lending/loans/<loan id>/return`: the copy goes
back on the shelf, and a late return adds a fine that `GET $G/members/fines` shows and that stops
the next borrowing with `"reason":"Unpaid fines: 150 cents"`.

## 10. Check the system

```bash
bunx tmn doctor --system     # boundaries, service names, internal routes, one handler per command
bunx tmn contracts update    # record the contracts; commit packages/contracts/contracts.json
bunx tmn contracts graph     # who publishes and who consumes each contract
```

```
event loans.loan-returned v1
  loans → catalog, notifications
command members.charge-late-fine v1 (owner members)
  loans → members
```

From now on `bun run contracts` (in CI) fails when a change to the contracts would break a
service that has not been redeployed yet, such as removing a field. To change one in a breaking
way, add version 2 next to it; see [contracts and versions](/guides/microservices#contracts-and-versions).

## 11. Test the whole system

`testSystem` runs the services in one process with an in-memory broker. Calls between them still go
through their clients, with real signed tokens, and `settle()` waits until every message is
delivered:

```ts include=snippets/examples/system/test/system.test.ts#system
```

One test tells the whole story, across four services (`join`, `decided` and `backdate` are small
helpers in the same file):

```ts include=snippets/examples/system/test/system.test.ts#test
```

Then the failures. `system.faults` takes a service down, makes the broker deliver everything
twice, and more:

```ts include=snippets/examples/system/test/system.test.ts#faults
```

And the gateway: one address, one login, internal routes closed:

```ts include=snippets/examples/system/test/system.test.ts#gateway
```

## 12. Deploy

```bash
bunx tmn gen infra --target compose   # infra/compose.yml, a Dockerfile, a database per service
bunx tmn gen infra --target k8s       # or Kubernetes manifests, with build.sh and deploy.sh
bunx tmn gen infra --target helm      # or the same as a Helm chart
cp infra/.env.example infra/.env      # SERVICE_SECRET, POSTGRES_PASSWORD, JWT_PRIVATE_KEY
docker compose -f infra/compose.yml --env-file infra/.env up --build
```

Each service gets a migration job that runs before it starts, a health check on `/ready`, and the
address of every other service. Only the gateway gets a port on the host. See
[deploying the system](/guides/microservices#deploying-the-system).

## When something fails

| What fails | What the member sees | What happens underneath |
|---|---|---|
| Members is down during a borrowing | `pending` a little longer | The saga retries `check-member` with a growing wait and carries on when members is back; if it stays down, the saga undoes and the answer is `refused` |
| No copy left | `refused`, "Every copy is lent out" | The catalog answers `NoCopyLeft`; the saga undoes and opens no loan |
| The broker is down | Nothing | Messages wait in each service's outbox and go out when it is back |
| A message is delivered twice | Nothing | The inbox skips it: no second mail, no second fine |
| Notifications is down | The mail comes later | Its messages wait on the broker until it is back |
| A listener keeps failing | Nothing, at first | After 5 tries the message is a dead letter: `tmn dlq list`, fix, `tmn dlq retry <id>` |

## Where the code is

The whole system is under
[`docs/snippets/examples/system/`](https://github.com/temenosjs/temenos/tree/main/docs/snippets/examples/system)
in the repository, laid out as above. Its tests run against Postgres in CI.

## Related

- [Microservices from the start](/guides/microservices-start): the ideas behind this page
- [Microservices reference](/guides/microservices): every option and default
- [Example: split an app into services](/guides/example-microservices): move one module out of an
  existing app
