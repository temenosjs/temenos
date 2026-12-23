# @temenosjs/server-timing

Shows in the browser how long your server took for each part of a request. It adds the standard `Server-Timing` header to every answer, and the browser's developer tools draw it. It answers one question fast: is it slow on the server, and where?

## Install

```bash
bunx temenos add server-timing
```

This adds the package and writes `.use(serverTiming())` in `src/app.ts`. There is nothing to set up.

## Usage

Add it before your modules:

```ts
// src/app.ts
export const app = createApp()
  .use(serverTiming()) // before your modules: routes added earlier are not timed
  .use(loanRoutes)
```

Call a route:

```bash
curl -i http://localhost:3000/loans
```

```text
server-timing: request;dur=0.105, beforeHandle;dur=0.047, handle;dur=12.8, total;dur=13.2
```

In Chrome or Edge, open the developer tools, then Network, click the request and open **Timing**. The numbers are milliseconds.

| Entry | What happened in it |
|---|---|
| `request` | Before the route was found |
| `parse` | The body was read |
| `transform`, `beforeHandle` | Validation, login and rate limits |
| `handle` | Your code |
| `afterHandle`, `mapResponse` | The answer was made ready |
| `error` | An error was turned into an answer |
| `total` | All of it |

A part that had nothing to do is left out.

### In production

It is off when `NODE_ENV` is `production`, because the header tells everyone how long your code takes. Turn it on for the people who need it:

```ts
serverTiming({
  enabled: true, // it is off in production unless you say so
  allow: ({ user }) => user?.role === 'admin', // only admins get the header
})
```

## Options

| Option | Default | What it does |
|---|---|---|
| `enabled` | on, except in production | Turns the header on or off |
| `allow` | everyone | Decides for each request who gets it: `({ request, path, user }) => boolean`. It must answer at once, not with a promise |
| `trace` | all parts | Leaves parts out: `{ parse: false, total: false }` |
| `hooks` | `false` | Also lists each step inside a part, such as `beforeHandle.2.resolve` |

It reads no environment variables. When it is off, requests cost nothing extra.

## When it fails

| What you see | Why | Fix |
|---|---|---|
| No header at all | `NODE_ENV` is `production`, or `allow` said no | Set `enabled: true`, and check `allow` |
| No header on some routes | They were added before the plugin | Move `.use(serverTiming())` up |
| The browser shows nothing for another site | It hides the header across origins | Send `Timing-Allow-Origin` from the server |

## Testing

The header is on in tests. Look for it with `response.headers.get('server-timing')`.

See the [tracing guide](https://temenosjs.github.io/temenos/guides/tracing#server-timing). To follow a request through several services, add [`@temenosjs/opentelemetry`](https://temenosjs.github.io/temenos/reference/plugins/opentelemetry).
