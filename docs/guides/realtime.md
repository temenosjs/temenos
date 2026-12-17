# Realtime

`realtime` pushes small messages from the server to browsers over **Server-Sent Events**: a normal
HTTP response that stays open. It goes through proxies, reconnects by itself and uses your login
and CSRF rules like any route. Use it to say "something changed" (a fine was paid, a job finished).
Messages from the browser stay ordinary `POST` routes.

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

There is no WebSocket support.
