---
"temenos": patch
---

WebSocket messages cost less (ADR-147). A socket route's messages are taken from Bun directly instead of through Elysia's per-message wrapper (a new object with fifteen bound functions and several promises per message), and a handler that waits for nothing no longer makes a promise. Frames are read and answers sent exactly as before; a handler now gets the same `ws` object for every message of a socket. On one core, a socket route that answers each message went from about 3.7-4.1 to 2.2-2.9 µs of server CPU per message (274k-324k to 412k-559k messages a second). Routes with their own `parse` or `response` keep Elysia's path.
