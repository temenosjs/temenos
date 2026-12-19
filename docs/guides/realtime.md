# Realtime

`realtime` pushes small messages from the server to browsers over **Server-Sent Events**: a normal
HTTP response that stays open. It goes through proxies, reconnects by itself and uses your login
and CSRF rules like any route. Use it to say "something changed" (a fine was paid, a job finished).
Messages from the browser stay ordinary `POST` routes. When the browser needs to talk back
constantly (a chat, a live desk, collaborative editing), use a [WebSocket route](#websockets).

## Declare, listen, publish

```ts
// src/modules/loans/loan.schema.ts
import { defineChannel, t } from 'temenos'

export const loanUpdates = defineChannel(
  'loan-updates',
  t.Object({ loanId: t.String(), status: t.String() }),
)
```

```ts
// a route the browser connects to: logged in and role-checked like any other
import { realtime, routes } from 'temenos'

export const loanRoutes = routes('/loans').get('/updates', ({ request }) =>
  realtime.stream(loanUpdates, request),
)
```

```ts
// anywhere in a request, job or listener
await realtime.publish(loanUpdates, { loanId, status: 'returned' }, { to: { userId: member.id } })
```

```js
// in the browser
const source = new EventSource('/loans/updates', { withCredentials: true })
source.addEventListener('loan-updates', (e) => console.log(JSON.parse(e.data)))
```

The channel name is the event name the browser listens for. `publish` checks the data against the
channel's schema (JSON only: dates as ISO strings).

## Who receives a message

- `{ to: { userId } }` reaches only that user's open streams; `{ to: { tenantId } }` only that
  tenant's. Without `to`, every open stream of the channel gets it, so in a multi-tenant app always
  send with `to.tenantId`.
- Who may open the stream is the route's business: use `role`, `public` and the other options as
  usual. `EventSource` cannot send an `Authorization` header, so use cookie login (Better Auth,
  OAuth) with `withCredentials`.

## What to expect

- **Missed messages are replayed for a few minutes.** When the connection drops, the browser
  reconnects by itself and sends the id of the last message it saw (`Last-Event-ID`). The stream
  first sends what that browser missed, then carries on. The last 100 messages of each channel are
  kept for 5 minutes. After a longer gap, or once more than 100 messages went by, nothing is
  replayed, so keep the truth in your database and have the browser refetch when it hears a
  message (or when the connection reopens after a long time).
- **Keep-alive.** A comment is sent every 15 seconds (`heartbeat` option: seconds, or a duration such as `'30s'`) so proxies do
  not close a quiet stream. If your proxy buffers responses, turn that off for the route
  (`X-Accel-Buffering: no` is already sent).
- **Slow readers** that stop reading are cut off after 256 unread messages.
- **Shutdown** ends every open stream first, so a deploy is not held up by connected browsers.

## More than one instance

Without a plugin, messages are delivered inside the process: with several instances a message
reaches only the browsers connected to the instance that published it, and the app warns once in
production. Add Redis and every instance hears every message:

```sh
tmn add redis
```

```ts
// src/app.ts
import { redis } from '@temenosjs/redis'

export const app = createApp().use(redis()).use(loanModule)
```

The same `redis()` that shares the cache carries realtime messages (Redis pub/sub) and keeps the
replay window in Redis, so a browser that reconnects to another instance still gets what it
missed. Nothing in your modules changes. If Redis goes away, a message still reaches the browsers
on the instance that sent it, and the connection comes back by itself; messages sent while an
instance was cut off are handed to its browsers when it reconnects (within the replay window).

## WebSockets

A WebSocket route is `.ws()` on a module, with the same rules as any other route of the module:
login unless `public`, `role`, the tenant, the rate limit on connecting, and the CSRF origin check
when the login is a cookie (a page on another site cannot open a socket as your user).

```ts
// src/modules/loans/loans.socket.ts
import { currentUser, realtime, routes, t } from 'temenos'
import { LoanError } from './loan.errors'
import { loanUpdates } from './loan.schema'

export const loanSocket = routes('/loans').ws('/desk', {
  role: 'staff',
  body: t.Object({ type: t.Literal('return'), loanId: t.String() }),
  channels: [loanUpdates],
  async message(ws, body) {
    const loan = await loans.findById(body.loanId)
    if (!loan) throw LoanError.NOT_FOUND()
    await loans.markReturned(loan, currentUser().id)
    await realtime.publish(loanUpdates, { loanId: loan.id, status: 'returned' })
    return { ok: true }
  },
})
```

```js
// in the browser
const socket = new WebSocket('wss://api.library.example/loans/desk')
socket.onmessage = (e) => {
  const frame = JSON.parse(e.data)
  if (frame.event === 'loan-updates') showLoan(frame.data)
  else if (frame.error) showError(frame.error.message)
}
socket.onopen = () => socket.send(JSON.stringify({ type: 'return', loanId: 'L1' }))
```

- **Handlers run as the user.** `open`, `message` and `close` run as the user and tenant who
  opened the socket: `currentUser()`, the database, `emit` and `realtime.publish` work as in a
  request. A value returned from `message` is sent back.
- **Messages are checked.** A message that does not match `body` gets
  `{ error: { statusCode: 400, code: 'VALIDATION_FAILED', details } }` and the socket stays open.
  A thrown error gets the same `{ error }` frame as the HTTP error body: your module's code, or a
  bare `500` that is reported and never shows the message.
- **Messages are limited.** `messageLimit: { max, per }` per socket, default 100 per 10 seconds
  (`false` turns it off). Over it the socket gets `RATE_LIMITED` and is closed with code 1008.
- **Channels.** `channels: [loanUpdates]` sends the channel's messages to the socket as
  `{ event, id, data }`, for this user and tenant only, like a stream. With `@temenosjs/redis`
  they come from every instance. There is no replay on a socket: refetch when it reconnects.
  Each instance subscribes to a channel once, and Bun sends each message to every socket it is
  for in native code, so thousands of sockets per instance are fine.
- **Slow readers** are cut off: a socket with more than 1 MB waiting to be sent (a phone that lost
  signal, a frozen tab) is closed, so it cannot fill the server's memory. The client reconnects
  and refetches.
- **Message size.** A message larger than the app's `bodyLimit` (1 MB by default) closes the
  socket with code 1009, the same limit as a request body.
- **Shutdown** closes open sockets with code 1001 first.
- Keep socket routes in a module without `errors`: a module's `errors` describe its HTTP answers
  and would narrow the type of what `ws.send` accepts. Throwing those errors works anywhere.

Use SSE when the browser only listens: it reconnects and catches up by itself and passes through
every proxy. Use a socket when it also sends a lot.
