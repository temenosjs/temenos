# @temenosjs/server-timing

Adds a `Server-Timing` header to every response, so the browser's network panel shows how long each phase of a request took on the server.

```bash
tmn add server-timing     # or: bun add @temenosjs/server-timing
```

```ts
import { serverTiming } from '@temenosjs/server-timing'

export const app = createApp().use(serverTiming()).use(loanModule) // before your modules
```

```
server-timing: request;dur=0.105, transform;dur=0.145, beforeHandle;dur=0.047, handle;dur=12.8, afterHandle;dur=0.008, mapResponse;dur=0.012, total;dur=13.2
```

- One entry per phase (`request`, `parse`, `transform`, `beforeHandle`, `handle`, `afterHandle`, `error`, `mapResponse`) and the `total`, in milliseconds. A phase with no hooks is left out.
- Off when `NODE_ENV` is `production`, unless `enabled: true`. The header tells anyone how long your code takes, so in production limit it with `allow`: `serverTiming({ enabled: true, allow: ({ user }) => user?.role === 'admin' })`. `allow` gets `{ request, path, user }` and must answer `true` synchronously.
- `trace: { parse: false, total: false }` leaves entries out; `hooks: true` also lists each hook inside a phase (`beforeHandle.2.resolve`).
- Built on Elysia's trace API with the option names of Elysia's own server-timing plugin. When it is off, nothing is registered and requests cost nothing extra.

See the [tracing guide](https://temenosjs.github.io/temenos/guides/tracing#server-timing).
