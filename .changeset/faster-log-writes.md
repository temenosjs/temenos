---
"temenos": patch
---

Faster request path. Log lines go to standard output once per turn of the event loop instead of one write per line (outside `NODE_ENV=test`): with `info` logs into a pipe, an empty GET serves 50 to 65 % more requests per second. Lines stay whole and in order, an `error` line is written at once, and what is buffered at exit (a crash included) is written before the process ends; the old one-write-per-line logger could drop up to half of its last lines at `process.exit` when the log pipe was full. The request-logging hook no longer makes every request's outer handler async, and a plugin that has started no longer builds a promise on every request.
