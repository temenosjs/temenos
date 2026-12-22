# @temenosjs/server-timing

## 1.1.0

### Minor Changes

- 248351b: New plugin `@temenosjs/server-timing` (ADR-149): a `Server-Timing` header on every response with how long each phase of the request took and the total, shown in the browser's network panel. Off in production unless `enabled: true`; `allow: ({ request, path, user }) => boolean` limits it per request. `tmn add server-timing` adds it before the modules.

### Patch Changes

- Updated dependencies [a7a4d80]
- Updated dependencies [2e9c29e]
- Updated dependencies [52644b4]
- Updated dependencies [203c930]
- Updated dependencies [f65cf5a]
- Updated dependencies [248351b]
  - temenos@1.12.0
