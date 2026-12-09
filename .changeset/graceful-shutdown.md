---
'temenos': minor
---

Graceful shutdown: on SIGTERM or SIGINT the server stops accepting connections, lets in-flight requests finish (30 s limit), stops plugins in reverse order and exits. Installed automatically when the server starts listening.
