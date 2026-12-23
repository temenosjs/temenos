# Recipes

Short, complete answers to jobs people ask about. Each recipe has the code and the test that proves it works. Take one, change the names, and read the linked guide when you want the details. The examples keep their data in a `Map` or an array so they fit on a screen; in your app that is a table.

<div class="recipe-index">

<TableFilter label="Filter recipes: login, email, csv, stripe…" scope=".recipe-index" />

| You want to | Recipe | Uses |
|---|---|---|
| Send a welcome email after sign-up | [Welcome email](#send-a-welcome-email-after-sign-up) | events, mail, queue |
| Log in with a one-time code sent by SMS | [SMS code](#log-in-with-a-code-sent-by-sms) | sms, cache, crypto, JWT |
| Lock an account after 5 wrong passwords | [Lock after wrong passwords](#lock-an-account-after-five-wrong-passwords) | cache, crypto, rate limit |
| Let members see only their own loans | [Own loans](#let-members-see-only-their-own-loans) | authorization, 404 |
| Keep each branch's data apart | [Branches](#keep-each-branch-s-data-apart) | tenants, multi-tenancy |
| Let members of an organization in, and no one else | [Organizations](#let-only-an-organization-s-members-in) | organizations, teams, tenants, membership, guard, 404 |
| Borrow a book exactly once, even when the request is retried | [Exactly once](#borrow-a-book-exactly-once) | idempotency, typed errors |
| Store fines in paise and show rupees | [Money](#store-money-in-paise-and-show-rupees) | Money, rupees, formatMoney |
| Download a CSV file | [CSV export](#let-an-admin-download-a-csv) | responses, role |
| Upload a profile photo and replace the old one | [Profile photo](#replace-a-member-s-profile-photo) | storage, uploads, signed links |
| Cache a slow list, and clear it on a change | [Cache](#cache-a-slow-list-and-clear-it-on-a-change) | cache |
| Email overdue reminders every morning | [Daily digest](#email-overdue-reminders-every-morning) | cron, mail, time zones |
| Build a slow report and tell the browser when it is ready | [Background report](#build-a-report-in-the-background-and-tell-the-browser) | jobs, realtime, SSE |
| Run a live chat room | [Chat](#run-a-live-chat-room-over-websockets) | WebSocket, channels |
| Handle each Stripe event once | [Stripe webhook](#handle-each-stripe-event-once) | webhooks, jobs, cache |
| Call a partner API, and cope when it is down | [Partner API](#call-a-partner-api-and-cope-when-it-is-down) | http, circuit breaker, cache |
| Summarise text with an AI model, and test it without one | [AI summary](#summarise-reviews-with-a-model) | ai, fakeAi, rate limit |
| Turn a feature on for some members | [Feature flag](#turn-a-feature-on-for-some-members) | flags |
| Answer errors in the member's language | [Languages](#answer-errors-in-the-member-s-language) | i18n |
| Count something on /metrics | [Metrics](#count-loans-on-metrics) | metrics |
| Take the app out of the load balancer when a dependency is down | [Readiness](#report-a-dependency-on-ready) | /ready, definePlugin |

</div>

## Accounts and access

### Send a welcome email after sign-up

Sign-up should answer at once. The mail is sent after the response, and retried on its own when the mail provider has a bad minute.

```ts include=snippets/recipes/welcome.ts#welcome
```

- `emit` says what happened. The sign-up code does not know who listens.
- `mail.queue` sends in the background. Without a mail plugin, development prints the mail in the log.
- In tests nothing is sent: `t.events.flush()` runs the listener and `t.queue.run('mail-send')` sends to `t.mail`.

```ts include=snippets/recipes/welcome.test.ts#test
```

See [Events](/guides/events) and [Mail](/guides/mail).

### Log in with a code sent by SMS

A member types a phone number, gets a 6-digit code, and types it back. The code works once, for 10 minutes, with 5 tries.

```ts include=snippets/recipes/sms-code.ts#code
```

- The code is kept as a hash, like a password, so the cache never holds a usable code.
- Two limits: 3 codes per 15 minutes per address (`rateLimit`), and 5 tries per code (`cache.increment`).
- `sms.queue` sends through the SMS plugin (`tmn add twilio` or `msg91`). The template is registered with the provider.

```ts include=snippets/recipes/sms-code.test.ts#test
```

See [SMS](/guides/sms), [Cache](/guides/cache) and [Authentication](/guides/auth#jwt).

### Lock an account after five wrong passwords

A rate limit per address does not stop someone who tries one account from many addresses. Count the failures per account too.

```ts include=snippets/recipes/login-lock.ts#lock
```

- The counter starts at the first wrong password and is gone 15 minutes later. A right password clears it.
- A wrong email and a wrong password get the same answer, so the route does not tell anyone which emails have an account.
- With more than one instance, add Redis (`tmn add redis`) so every instance counts together.

```ts include=snippets/recipes/login-lock.test.ts#test
```

See [Rate limiting](/guides/rate-limiting) and [Hashing and encryption](/guides/crypto).

### Let members see only their own loans

A member lists and opens their own loans. Someone else's loan answers `404`, as if it did not exist, and an admin sees every loan.

```ts include=snippets/recipes/own-loans.ts#own
```

```ts include=snippets/recipes/own-loans.test.ts#test
```

See [Authorization](/guides/authorization).

### Keep each branch's data apart

One app serves several library branches. A member's login says which branch they belong to, and every query uses it.

```ts include=snippets/recipes/branches.ts#branches
```

- `requireTenant()` answers the branch, or `400 TENANT_REQUIRED` when the login has none.
- On Postgres, add `tenantId()` columns and row-level security, so a forgotten filter cannot leak another branch's rows.

```ts include=snippets/recipes/branches.test.ts#test
```

See [Multi-tenancy](/guides/multi-tenancy).

### Let only an organization's members in

People join organizations (reading clubs, branches, teams), and the organization is in the URL. Members work in it; anyone else gets `404`, the same as for an organization that does not exist.

```ts include=snippets/recipes/organizations.ts#organizations
```

- `tenantFromPath('/orgs')` makes the organization the request's tenant, so `currentTenant()` and row-level security use it.
- `requireMembership()` is a guard: it runs before the body is validated, so a stranger never gets a `400` that describes the route.

```ts include=snippets/recipes/organizations.test.ts#test
```

See [Organizations as tenants](/guides/multi-tenancy#organizations-as-tenants).

## Data and files

### Borrow a book exactly once

A member's phone loses the connection after sending the request. They tap again. The book must not be borrowed twice, and the second answer must be the first one.

```ts include=snippets/recipes/borrow.ts#borrow
```

Nothing to turn on: a POST honours the `Idempotency-Key` header. The app sends the same key on every retry:

- first request: `201`, and the answer is remembered for 24 hours;
- retry with the same key and body: the same `201` with `Idempotent-Replayed: true`, and the handler does not run;
- a new attempt with a different key: the rule decides, here `409 ALREADY_ON_LOAN`.

The test shows all three:

```ts include=snippets/recipes/borrow.test.ts#borrow
```

See [Idempotency keys](/guides/idempotency) and [Errors](/guides/errors).

### Store money in paise and show rupees

Amounts are whole paise everywhere: in the database, in the API and in your sums. Only people see rupees.

```ts include=snippets/recipes/fines.ts#money
```

```ts include=snippets/recipes/fines.test.ts#test
```

See [Common schemas](/guides/common-schemas).

### Let an admin download a CSV

Return a `Response` with the file's type and name, and the browser downloads it.

```ts include=snippets/recipes/csv.ts#csv
```

- Cells are quoted when they need it, and a cell that starts with `=` cannot run as a formula in a spreadsheet.
- For a very large export, build the file in a [background job](#build-a-report-in-the-background-and-tell-the-browser) and hand out a signed link.

```ts include=snippets/recipes/csv.test.ts#test
```

See [Responses](/guides/responses) and [Authorization](/guides/authorization).

### Replace a member's profile photo

The member uploads a photo. The new file is saved first and the old one is deleted after, so a failed upload never leaves them without a photo.

```ts include=snippets/recipes/photo.ts#photo
```

- `t.File` checks the declared type before the handler runs. `storage.put` checks the real bytes and the size again.
- Without a storage plugin, files go to the local disk. `tmn add s3` moves them to a bucket, with no change here.

```ts include=snippets/recipes/photo.test.ts#test
```

See [File storage](/guides/storage).

### Cache a slow list and clear it on a change

```ts include=snippets/recipes/catalog-cache.ts#cache
```

`cache.wrap` stores the answer for 5 minutes. Adding a book deletes it, so the next reader sees the new list at once. With several instances, `tmn add redis` gives them one cache.

```ts include=snippets/recipes/catalog-cache.test.ts#test
```

See [Cache](/guides/cache).

## Background work and live updates

### Email overdue reminders every morning

Run once a day, on one server even when you run several, and send each member their own mail.

```ts include=snippets/recipes/digest.ts#digest
```

- `cron` takes a name, a schedule and a time zone. It runs on one instance at a time, however many you run ([Jobs](/guides/jobs) says how).
- `mail.queue` sends in the background and retries each mail on its own, so one bad address does not stop the rest.
- In tests nothing is sent: `t.queue.run(...)` runs the job now and `t.mail.sent` has the messages.

```ts include=snippets/recipes/digest.test.ts#digest
```

See [Jobs and scheduling](/guides/jobs) and [Mail](/guides/mail).

### Build a report in the background and tell the browser

The request answers at once with an id. A job does the slow work, then tells only that member's browser that the report is ready.

```ts include=snippets/recipes/report.ts#report
```

```js
// in the browser
const updates = new EventSource('/reports/updates', { withCredentials: true })
updates.addEventListener('report-ready', (e) => download(JSON.parse(e.data).reportId))
```

```ts include=snippets/recipes/report.test.ts#test
```

See [Background jobs](/guides/jobs) and [Realtime](/guides/realtime).

### Run a live chat room over WebSockets

Members of a book club talk in their club's room. Each message is checked against a schema, limited to 20 per 10 seconds, and sent to everyone in the room; the room hears who comes and goes.

```ts include=snippets/recipes/chat.ts#chat
```

```ts
// in the browser: reconnects by itself and catches up on what it missed
import { connectSocket } from 'temenos/client'

const room = connectSocket('/book-club/7/live')
room.on('club-message', (message) => show(message))
room.on('presence', ({ userId, online }) => mark(userId, online))
room.onError((error) => showError(error.message))
room.send({ text: 'Chapter 3 tonight?' })
```

With more than one instance, `tmn add redis` lets a message reach members connected to any of them.

```ts include=snippets/recipes/chat.test.ts#test
```

Start one with `tmn gen socket book-club`. See [WebSocket apps](/guides/websockets).

## Integrations and AI

### Handle each Stripe event once

Stripe sends an event until it gets a `2xx`, and may send it again even then. Check the signature, count each event id once, and do the work in a job.

```ts include=snippets/recipes/stripe-events.ts#stripe
```

```ts include=snippets/recipes/stripe-events.test.ts#test
```

See [Webhooks](/guides/webhooks) and [Payments](/guides/payments).

### Call a partner API and cope when it is down

```ts include=snippets/recipes/partner.ts#partner
```

- Every call has a timeout, and a GET that times out or gets a 502, 503 or 504 is tried again, waiting longer each time.
- After 5 failures the circuit opens: for 30 seconds calls fail at once, so members are not kept waiting on a dead service.
- The last good answer is kept for a week, so a bad day upstream does not show on your pages.

```ts include=snippets/recipes/partner.test.ts#test
```

See [Calling other services](/guides/http).

### Summarise reviews with a model

```ts include=snippets/recipes/summary.ts#summary
```

- The answer comes back in the `Summary` shape, or the call fails. Nothing unchecked reaches the client.
- Every failure (timeout, refusal, an answer in the wrong shape, the provider down) becomes one error with your own code.
- `tmn add anthropic` or `tmn add openai` picks the model. The tests use `fakeAi`, so they never call one.

```ts include=snippets/recipes/summary.test.ts#test
```

See [AI models](/guides/ai).

## Running in production

### Turn a feature on for some members

```ts include=snippets/recipes/flag.ts#flag
```

Set `FLAG_FINE_WAIVER=10%` to show it to one member in ten, `true` for everyone, or `false` to turn it off without a deploy. To do it from a dashboard, run `bunx tmn add posthog` or `bunx tmn add launchdarkly`: the code stays the same.

```ts include=snippets/recipes/flag.test.ts#test
```

See [Feature flags](/guides/flags).

### Answer errors in the member's language

```ts include=snippets/recipes/language.ts#language
```

The language comes from `Accept-Language`. The `code` stays the same in every language, so clients keep switching on it.

```ts include=snippets/recipes/language.test.ts#test
```

See [Translated errors](/guides/i18n).

### Count loans on /metrics

```ts include=snippets/recipes/metric.ts#metric
```

```ts include=snippets/recipes/metric.test.ts#test
```

See [Health and metrics](/guides/operations).

### Report a dependency on /ready

```ts include=snippets/recipes/ready.ts#ready
```

`/health` says the process is alive, and `/ready` says it can serve. Point the platform's liveness probe at `/health` and its readiness probe at `/ready`.

```ts include=snippets/recipes/ready.test.ts#test
```

See [Health and metrics](/guides/operations).

## More tasks, and where they are

| You want to | Start here |
|---|---|
| Accept a payment | [Payments](/guides/payments) |
| Charge every month, with a trial | [Subscriptions](/guides/subscriptions) |
| Take payments with PayPal, Paddle, Mollie, Cashfree or Paystack | [Payment providers](/guides/payments#providers) |
| Use Stripe and Razorpay in one app | [Two providers](/guides/payments#two-providers-in-one-app) |
| List with pagination, filters and search | [Lists](/guides/lists) |
| Keep a history of who changed what | [Audit log](/guides/audit-log) |
| Soft delete | [Columns](/guides/columns) and [`resource()`](/guides/resource) |
| Tell a member something in the app, by email, SMS or push | [Notifications](/guides/notifications) |
| Let people choose what they are notified about | [Notifications](/guides/notifications#what-people-choose) |
| Remind a member before a due date, and cancel it on return | [Background jobs](/guides/jobs) |
| Rotate an encryption key | [Hashing and encryption](/guides/crypto) |
| Move a module into its own service | [Microservices](/guides/microservices#moving-a-module-into-its-own-service) |

## Related

- [What are you building?](/guides/start)
- [Your first API](/guides/tutorial)
- [Test your routes](/guides/testing)
