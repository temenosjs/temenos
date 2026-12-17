# @temenosjs/gateway

## 1.2.0

### Minor Changes

- a7bd180: WebSockets with the route rules, and live connections through the gateway. A `.ws()` route on a `routes()` module now runs its handlers as the user and tenant who connected (so `currentUser()`, the database and `realtime.publish` work), checks each message against `body` and answers bad messages and thrown errors with an `{ error }` frame, limits messages per socket (`messageLimit`, default 100 per 10 s), forwards realtime `channels`, refuses cross-site upgrades that ride a login cookie, honours `public` and `rateLimit`, and is closed at shutdown. `@temenosjs/gateway` passes event streams on as they arrive and joins WebSockets to the service's own socket route; `socketForwarder()` in `temenos/services` does the same for any app.

### Patch Changes

- Updated dependencies [0be737b]
- Updated dependencies [a7bd180]
- Updated dependencies [a7bd180]
- Updated dependencies [a7bd180]
  - temenos@1.4.0

## 1.1.0

### Minor Changes

- 6b60e77: Testing a system and the gateway (ADR-117). `temenos/testing`: `testSystem({ catalog, loans, … })` runs several services in one process (their `service()` clients reach each other by name, through real timeouts, retries, breakers and signed tokens; one memory broker; retries wait milliseconds) with `system.faults` (`down`, `slow`, `failing`, `brokerDown`, `duplicate`, `outOfOrder`, `heal`); `fakeService<App>(name)`, a typed fake of another service; `runSaga(t, Saga, input, { faults })`; `memoryBroker()` gains `redeliver`, `hold` and `release`. `temenos/services`: `forwarder(name)` passes outside requests on to a service, and `SystemApp`/`SystemClient` type one client over a whole system. New plugin `@temenosjs/gateway`: one public entry point that routes by prefix, checks the user once and passes it on (internal routes stay closed), rate-limits and merges every service's API reference. Fixed: login, CSRF, rate limit, body limit, idempotency and validation options were not found for routes made with `.all()`.

### Patch Changes

- Updated dependencies [4afdafb]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [6b60e77]
- Updated dependencies [467fd22]
  - temenos@1.2.0
