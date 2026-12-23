# @temenosjs/opentelemetry

## 1.1.1

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- f8034bb: The framework is called Temenos JS now, in the docs, READMEs, `llms.txt`, the AI kit and the messages of `tmn` (ADR-193). Packages, commands, imports, and the names of alerts, metrics and message headers stay the same, so there is nothing to change in an app.
- 75fc54a: Each plugin now names the major versions of its underlying package that it was tested with, and `tmn doctor` warns about one outside them (`plugin-packages`), because Bun installs it without a word (npm refuses): `mongodb` 6 to 8 (8 is new and passes), `prisma` 7 and 8, `kysely` 0.28 and 0.29, `mysql2` 3, `@libsql/client` 0.10 to 0.18, `nodemailer` 7 to 11, `amqplib` 2.2 and later 2.x. `amqplib` before 2.2 was accepted but never worked properly: the plugin could not reconnect, or never connected.
  
  The docs of `@temenosjs/posthog` now say that `refreshSeconds` below 5 has no effect with `POSTHOG_SECRET_KEY` and `posthog-node` 6.12 or later.
  
  `@temenosjs/opentelemetry` also accepts version 0.303 of the OpenTelemetry exporters.
- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0

## 1.1.0

### Minor Changes

- 2e9c29e: Logging (ADR-153). In a terminal outside production, log lines are now readable (`09:41:02.123 INFO  GET /books/12 200 3.42ms  requestId=...`, error stacks below); elsewhere they stay JSON. Choose with `createApp({ logger: { format } })` or `LOG_FORMAT`. `LOG_LEVEL` sets the level when `createApp` does not. New `logger.levels` sets a level per module, plugin or job (`{ loans: 'debug' }`), and `setLogLevel(app, level, part?)` changes a level while the app runs. Request lines: `requests: { slowMs }` writes slow requests at `warn` with `slow: true`, `requests: { sampleRate }` keeps a share of successful ones (failures are always written), `requests: false` turns them off. Plugins receive every line with `onLog` in `setup`, and `opentelemetry({ logs: true })` sends log lines to the collector as OpenTelemetry logs linked to their traces.

### Patch Changes

- Updated dependencies [a7a4d80]
- Updated dependencies [2e9c29e]
- Updated dependencies [52644b4]
- Updated dependencies [203c930]
- Updated dependencies [f65cf5a]
- Updated dependencies [248351b]
  - temenos@1.12.0

## 1.0.0

### Major Changes

- Temenos 1.0. The public API is frozen (ADR-096): nothing breaks from 0.3.2, and a breaking change from here on needs a new major version. Moving from 0.3: `bun add temenos@latest` and each `@temenosjs/*` package you use (see Upgrading).

### Patch Changes

- Updated dependencies [0a2ec99]
  - temenos@1.0.0

## 1.0.0-rc.0

### Major Changes

- Release candidate for 1.0. The public API is frozen (ADR-096): no breaking changes from 0.3.2, and from 1.0 on a breaking change needs a new major version. Try it with `bun add temenos@next`.

### Patch Changes

- Updated dependencies
  - temenos@1.0.0-rc.0

## 0.1.4

### Patch Changes

- 98c24c3: npm now links to the docs site: `homepage` points at https://temenosjs.github.io/temenos/ (each plugin at its own page there), and every README links to the matching guide.
- Updated dependencies [956001a]
- Updated dependencies [e5081df]
- Updated dependencies [98c24c3]
  - temenos@0.3.2

## 0.1.3

### Patch Changes

- 83836a7: `ErrorBody` (the body of a documented error) is exported, so a `.d.ts` can be written for exported routes that use `errors`. Before, a plugin or service built with `declaration: true` failed with TS2883 (ADR-097). `SpanOptions` has an optional `headers`: a `Tracing` provider's `span()` then continues the trace in a message's headers instead of the current one, in its own context, so one message's trace never leaks into the next (ADR-101). `@temenosjs/opentelemetry` supports it.
- 3d1a933: The README on npm is the full one, and its links point to the docs site instead of paths that only work in the repository.
- Updated dependencies [83836a7]
- Updated dependencies [3d1a933]
  - temenos@0.3.1

## 0.1.2

### Patch Changes

- Updated dependencies [c7755b8]
- Updated dependencies [ec8055d]
- Updated dependencies [0aec38b]
  - temenos@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [062b536]
- Updated dependencies [d134faa]
- Updated dependencies [f62823e]
  - temenos@0.2.0

## 0.1.0

### Minor Changes

- 781b511: First release of Temenos and its official plugins. Before 1.0 a minor release may change behaviour
  or the API; a patch release only fixes.

### Patch Changes

- Updated dependencies [781b511]
  - temenos@0.1.0
