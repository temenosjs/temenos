---
"temenos": minor
---

WebSocket apps made simple (ADR-136): rooms (`realtime.join`/`leave`, `publish(..., { to: { room } })`, `skipSender`), who is online (`presence: true`, `realtime.online(room)`), sockets catch up on reconnect (`?lastEventId=`), a value returned from `open` is sent, a dependency-free browser client (`connectSocket` from `temenos/client`), `t.socket()` in tests, and `tmn gen socket <name>`.
