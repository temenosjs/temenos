# WebSocket apps

Chat rooms, live auctions, multiplayer games, shared boards, live dashboards, collaborative
editors: anything where many people are connected at once and hear each other. Temenos JS gives you
the parts every one of these needs, so you write only what your app does:

- **Rooms.** A socket joins a room (`realtime.join(room)`); a message published to the room reaches
  every socket in it, on every instance.
- **Who is online.** `presence: true` tells the room when someone comes online or goes offline, and
  `realtime.online(room)` lists them.
- **Logins, checks and limits.** A socket route has the same login, role, tenant and rate-limit
  rules as any route. Every message is checked against `body`, and each socket is limited.
- **Reconnecting.** The browser client reconnects by itself and is sent what it missed.
- **Testing.** `t.socket()` opens a logged-in socket in a test.

## Start with one command

```sh
tmn gen socket book-club
```

It writes a module with a channel, a socket route with rooms and presence, a test that passes, and
adds the route to your app. Open `/book-club/<room>/live` and send `{ text }`.

## The server

A **channel** is the shape of what sockets hear. Declare it in the module's `*.schema.ts`:

```ts include=snippets/websockets/chat.ts#schema
```

**Who may be in a room** is your rule. The room comes from the URL, so write the check first, in
one function, and make it answer `false` for anyone it does not know:

```ts include=snippets/websockets/chat.ts#access
```

The **socket route** is `.ws()` on a module. Put it in its own file in the module (`*.socket.ts`):

```ts include=snippets/websockets/chat.ts#socket
```

- Ask `canJoin` before `realtime.join`, before publishing a member's message and before answering
  who is online. The catch-up after a reconnect and the room's presence come with the join, so
  they pass the same check. `tmn gen socket` writes this function answering `false` for everyone:
  nobody is in a room until you write the rule.

- `open`, `message` and `close` run as the member who connected, like a request: `currentUser()`,
  the database, `emit`, jobs and `realtime.publish` all work. `ws.data.params` holds the URL's
  parameters.
- A value returned from `open` or `message` goes back to that socket only. Return the newcomer's
  first state from `open`, or the answer to a message from `message`.
- `channels` lists what the socket can hear. A message published without a room reaches every
  socket of the channel; a message published `{ to: { room } }` reaches the sockets in that room.
- `{ to: { userId } }` reaches only that user's sockets (all their tabs and phones), in any room.
- `skipSender: true` reaches everyone in the room except the socket that sent it (typing
  indicators, cursor moves).
- Publish from anywhere, not only from a socket: an HTTP route, a job, an event listener.

## The browser

`temenos/client` has no dependencies and runs in browsers, phone apps, Bun and Node:

```ts include=snippets/websockets/client.ts#client
```

- `socket.on(channel, listener)` gets the data of each message of that channel. Pass the channel
  itself (it types the data) or its name.
- `socket.onMessage` gets what a handler returned; `socket.onError` gets refused messages
  (`VALIDATION_FAILED`, `RATE_LIMITED`, or your module's error codes).
- **It reconnects by itself** (after 0.5 s, doubling up to 10 s), keeps what you send meanwhile, and
  asks for what it missed: the server sends the messages of its channels and of the rooms it joins
  in `open` that were published while it was away (the last 100 per channel or room, for 5
  minutes). A room joined later, from a message, starts from its next message.
- **`socket.onResync(listener)`** runs when the socket came back after a longer gap (more than 5
  minutes, or more than 100 messages): the catch-up is not everything, so load the latest state from
  your API there.

```ts
socket.onResync(() => refetchBoard())
```
- A relative path uses the page's own host (`wss:` on an `https:` page). Logins with a cookie
  (Better Auth, OAuth) work as they do for HTTP. A browser cannot send an `Authorization` header on
  a WebSocket.

Not using the client? Any WebSocket works. Frames are JSON: realtime messages are
`{ event, id, data }`, errors are `{ error: { statusCode, code, message } }`, and anything else is
what your handler returned. To catch up after reconnecting, add `?lastEventId=<the last id seen>`
to the URL; a `{ resync: true }` frame then means the gap was too long to replay, so reload.

## Who is online

With `presence: true` on the route, the room's sockets hear a `presence` frame when a member's
first connection joins and when their last one leaves (a second tab is not news):

```json
{ "event": "presence", "id": "…", "data": { "room": "7", "userId": "ravi", "online": true } }
```

`realtime.online(room)` answers the ids of the members connected now, from anywhere (a route, a
job). Only logged-in sockets are counted. If an instance crashes, its members drop off the list
within a minute.

## The server holds the truth

For an auction, a game or a shared board, check each move on the server and tell the room:

```ts include=snippets/websockets/auction.ts#auction
```

A thrown error goes back to the socket that sent the message as an `{ error }` frame, and the
socket stays open. Anything else thrown is a `500` that is reported and never shows its message.

## Rooms

- A socket can be in many rooms. Call `realtime.join(room)` and `realtime.leave(room)` from `open`
  or `message` (a member opens a second conversation without a second socket). Closing the socket
  leaves its rooms.
- Rooms belong to the tenant: in a multi-tenant app, tenant A's room `42` never hears tenant B's.
- A message published inside a tenant (a socket handler, request, job or listener of it) reaches
  only that tenant's sockets. Add `to: { allTenants: true }` to send to every tenant on purpose.
- A room name is any string (or number) up to 200 characters, such as an id from your database.
  Check that the member may be in the room before `join` (the `canJoin` function above): a room
  name taken from the URL or a message is whatever the client wrote.
- A room with no tenant (a request that came without one) is never a tenant's room, whatever its
  name.
- A socket can be in 100 rooms at a time: one more join gets a `TOO_MANY_ROOMS` error until it
  leaves one.
- Join again in `open` after a reconnect: work out the member's rooms from the URL or the database,
  not from earlier messages.

## Test it

`t.socket(path, { user })` opens a socket logged in as that user:

```ts include=snippets/websockets/chat.test.ts#test
```

```ts include=snippets/websockets/auction.test.ts#test
```

- `socket.next('club-message')` waits for the next message of that channel (`'presence'` for
  presence) and answers its data.
- `socket.next()` waits for the next other frame: what a handler returned, or an `{ error }`.
- Each frame is taken once; after two seconds it fails and lists what arrived.

## More than one instance

```sh
tmn add redis
```

With Redis every instance hears every room, and the list of who is online is shared. Nothing in
your modules changes. Without it, messages reach only the sockets of the instance that published
them, and the app warns once in production.

## Limits and safety

- **Messages are checked.** One that does not match `body` gets `VALIDATION_FAILED` and the socket
  stays open.
- **Messages are limited.** `messageLimit: { max, per }` per socket, default 100 per 10 seconds;
  `false` turns it off. Over it the socket gets `RATE_LIMITED` and is closed with code 1008 (the
  client reconnects after its wait).
- **Message size.** A message larger than the app's `bodyLimit` (1 MB by default) closes the
  socket with code 1009, the same limit as a request body.
- **Slow readers** are cut off: a socket with more than 1 MB waiting to be sent (a phone that lost
  signal, a frozen tab) is closed, so it cannot fill the server's memory. The client reconnects and
  catches up. Each one is logged as a warning, `realtime client is not reading; closing its socket`,
  with the path, user, tenant, request id, bytes waiting and how long it was connected, and counted
  on `/metrics` as `temenos_realtime_slow_clients_total{transport="websocket"}` (streams count
  under `transport="sse"`). `temenos_websockets_open` is the number of sockets open on the
  instance.
- **Many sockets.** Each instance subscribes to a channel or room once, and Bun sends each message
  to every socket it is for in native code: three instances held 20,000 sockets and 400,000
  messages a second in the [load test](./load-testing.md#websockets).
- **Connecting** goes through the route's login, `role`, tenant and rate limit, and the CSRF origin
  check when the login is a cookie, so a page on another site cannot open a socket as your member.
- **A socket ends with its login.** The login is checked when the socket opens, not on every
  message. When it has an end (a JWT's `exp`, a Better Auth session's expiry, an API key's
  `expiresAt`), the socket is closed at that time with code 1008 and the reason `login expired`;
  the client connects again and needs a login that is still good.
- **Logging out, banning, changing a role:** call `await realtime.disconnect({ userId })`. It
  closes that user's sockets and streams on every instance (code 1008, reason `logged out`); a
  socket that connects again passes the route's login and role like any new one. Add `tenantId` to
  close only the user's connections in that tenant. `@temenosjs/better-auth` calls it for you on
  sign-out, revoked sessions, a ban, a role or password change and a removed user (its own routes
  and the user dashboard). With JWTs, API keys or your own provider, call it where you revoke the
  key or ban the member.
- **One user, 100 sockets** on an instance: the next one gets a `TOO_MANY_CONNECTIONS` error and is
  closed with code 1008.
- **Shutdown** closes open sockets with code 1001 first; the client reconnects to another instance.
- Keep socket routes in a module without `errors`: a module's `errors` describe its HTTP answers
  and would narrow the type of what `ws.send` accepts. Throwing those errors works anywhere.
- Through `@temenosjs/gateway`, sockets pass on to the service unchanged.

## Sockets or Server-Sent Events?

If the browser only listens (a notification, "your report is ready"), use a
[Server-Sent Events stream](/guides/realtime): it passes through every proxy and reconnects by
itself. Use a socket when the browser also talks a lot.
