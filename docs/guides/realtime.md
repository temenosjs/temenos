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

- **Fire and forget.** A browser that is offline or between reconnects misses messages; nothing is
  replayed. Keep the truth in your database and have the browser refetch when it hears a message
  (or when the connection reopens).
- **Keep-alive.** A comment is sent every 15 seconds (`heartbeat` option: seconds, or a duration such as `'30s'`) so proxies do
  not close a quiet stream. If your proxy buffers responses, turn that off for the route
  (`X-Accel-Buffering: no` is already sent).
- **Slow readers** that stop reading are cut off after 256 unread messages.
- **Shutdown** ends every open stream first, so a deploy is not held up by connected browsers.
- **One instance.** Messages are delivered inside the process. With several instances a message
  reaches only the browsers connected to the instance that published it. A provider for the
  `Realtime` contract (for example over Redis) lifts that; in production the app warns once.

There is no WebSocket support.
