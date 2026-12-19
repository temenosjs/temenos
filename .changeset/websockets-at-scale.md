---
"temenos": minor
---

WebSockets at scale (ADR-136): channel messages reach sockets through Bun's native topics (one subscription per instance and channel instead of one per socket; at saturation p99 delivery went from seconds to about 100 ms); a socket with more than 1 MB waiting for a client that stopped reading is closed instead of growing server memory (500 stalled sockets took an instance to 8.3 GB before); a socket message larger than `bodyLimit` (1 MB by default, was 16 MB) closes the socket with 1009; an SSE client resuming with `Last-Event-ID` no longer gets a message twice when Redis delivers it live after the replay. New `ops/load/k6-ws.js`.
