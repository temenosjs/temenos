---
'temenos': minor
---

Realtime catch-up now says when it is not whole: after a gap longer than what is kept (5 minutes or 100 messages), an SSE stream sends a `resync` event and a WebSocket is sent `{ resync: true }`, which `connectSocket` hands to the new `onResync` listener, so the app reloads its state. A socket's catch-up covers its channels and the rooms it joins in `open`; a room joined later starts from its next message. The channel name `resync` is reserved. Slow clients cut off for not reading are logged with path, user, tenant and bytes waiting, and counted as `temenos_realtime_slow_clients_total` on `/metrics`, with `temenos_websockets_open` for open sockets (ADR-139).
