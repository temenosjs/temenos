# Graceful shutdown

When your server gets `SIGTERM` (a deploy, a scale-down) or `SIGINT` (Ctrl+C), Temenos JS stops it
without dropping requests. You write nothing; it is installed when the server starts listening.

```ts include=snippets/shutdown/main.ts#app
```

In order:

1. The server stops accepting new connections.
2. Requests already running finish.
3. Plugins stop in the reverse order they started (`onStop`), so the database closes after the
   things that use it.
4. Your own `.onStop()` hooks run, then the process exits with code `0`.

If this takes longer than 30 seconds, requests still running are cut, the rest of the shutdown
continues and the process exits with code `1`. A second signal exits immediately with `1`. Each step is
logged (`shutting down`, `shutdown complete` with `clean: true | false`).

A hook that throws while stopping is logged and does not stop the others.

## Errors nobody caught

While the server runs, Temenos JS also catches what no code caught, so it is logged with the app's
logger and sent to the error tracker (Sentry) instead of being printed raw:

- A **rejected promise nobody awaited** (`unhandledRejection`) is logged and reported, and the app
  keeps running.
- An **uncaught exception** is logged and reported, then the app shuts down (up to 5 seconds) and
  the process exits with code `1`. After one, the process cannot be trusted, so let your process
  manager or orchestrator start a fresh one.

## Good to know

- Apps served through `app.handle()` (tests) never touch process signals.
- Give your platform at least 30 seconds to wait: in Kubernetes keep `terminationGracePeriodSeconds`
  at 30 or more (the files from `tmn gen infra --target k8s` use 45, with a 5 second `preStop`).
- Calling `app.stop()` yourself stops the server and plugins the same way, without the time limit.
- Once shutdown has begun, `/ready` answers `503` so the load balancer stops sending traffic (see
  [Operations](operations.md)). Give the balancer a few seconds to notice before the process receives
  SIGTERM, for example with a `preStop` sleep.
- Under load, a request the server has begun is always finished and answered; a request it has not begun
  fails at the connection (refused or reset), so a client or balancer can retry it. This is tested with
  60 clients sending continuously while the process gets SIGTERM.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Exit code `1` after a deploy | A request or plugin took longer than 30 s to finish | Find the slow request in the logs (`requestId`); shorten it with a route `timeout` |
| Process ignores Ctrl+C | A second handler of your own replaced the signal behaviour | Remove your own `process.on('SIGINT')` or call `app.stop()` from it |

## Related

- Plugins (lifecycle)
- Logging
