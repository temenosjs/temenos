# @temenosjs/sentry

Sends the errors you did not expect to [Sentry](https://sentry.io): every `500`, every job that failed and every event listener that threw, with the request's id and the user's id. You write nothing for it: add the plugin, and mistakes in production find you.

## Install

```bash
bunx temenos add sentry
```

This adds the package, writes `.use(sentry())` as the first plugin in `src/app.ts` and lists `SENTRY_DSN` in `.env.example`.

## Set it up

1. In Sentry, create a project for the platform Bun or Node.js.
2. Copy its DSN from the project's settings, **Client Keys (DSN)**.
3. Put it in your host's settings for production. Leave it empty on your machine: with no DSN nothing is sent, and errors are in the log as always.

   ```bash
   SENTRY_DSN=https://abc123@o1.ingest.sentry.io/42
   ```

## Usage

Add it first, so it sees the errors of everything after it:

```ts
// src/app.ts
import { sentry } from '@temenosjs/sentry'
import { createApp } from 'temenos'
import { env } from './config/env'
import { loanRoutes } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(sentry({ release: env.GIT_SHA })) // first, so it sees every error. SENTRY_DSN
  .use(loanRoutes)
```

To try it, throw an error in a route, call it, and look at the project's Issues in Sentry.

| Reported | Not reported |
|---|---|
| Errors that answer `500` | The client's own mistakes (`4xx`) |
| Jobs and crons that failed | The errors you declared with `errors()` |
| Event listeners that threw | |

Each report has the request id as a tag. The client got the same id in the answer, and it is in every line of the log, so you can go from a complaint to the error and its log.

`release` names the version that runs, so Sentry can say which deploy brought an error. Set it to the commit when you build.

## What is sent

Each report is the error and what is needed to find it. This is all of it:

| Sent | From | To leave it out |
|---|---|---|
| The error's name, message and stack. Secret values (`secret: true` variables), the values a database query ran with and the passwords inside addresses are removed first | Temenos JS | Do not put personal data in the messages of the errors you throw |
| The request id, the status, the job or event name, as tags | Temenos JS | |
| The user's id, as the Sentry user. Nothing else about the user | Temenos JS | |
| A few lines of your source code around each line of the stack | The Sentry SDK (`ContextLines`) | Your own `Sentry.init`, below |
| The machine's host name (`server_name`) | The Sentry SDK | `serverName: 'api'` in your own `Sentry.init` |
| The runtime, the operating system, the cloud the machine runs in, and the names and versions of the installed packages | The Sentry SDK (`Context`, `Modules`) | Your own `Sentry.init`, below |

Not sent: the request's headers, cookies, query string and body, the client's address, and breadcrumbs. The SDK would keep the last console lines and outgoing calls of the whole process and attach them to the next error, whoever's request they came from, so the plugin keeps none. Outgoing calls get no `sentry-trace` or `baggage` header: no trace is sent, and those headers would go to every host your app calls.

To decide yourself, set Sentry up before the app is made. The plugin then keeps your setup and only reports through it:

```ts
// src/sentry.ts, imported first in src/main.ts
import * as Sentry from '@sentry/bun'

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  serverName: 'library-api',
  maxBreadcrumbs: 0, // breadcrumbs are shared by all requests of the process
  tracePropagationTargets: [], // no sentry-trace and baggage headers on outgoing calls
  integrations: (defaults) =>
    defaults.filter((integration) => !['ContextLines', 'Modules'].includes(integration.name)),
})
```

## Options

| Option | Default | What it does |
|---|---|---|
| `dsn` | `SENTRY_DSN` | Where to send |
| `environment` | `NODE_ENV` | The name shown in Sentry, such as `staging` |
| `release` | `SENTRY_RELEASE` | The version that runs |
| `sampleRate` | `1` | The share of errors to send: `0.25` is one in four |

## Environment variables

| Variable | What it is |
|---|---|
| `SENTRY_DSN` | The project's DSN. Empty: nothing is sent |
| `SENTRY_RELEASE` | The version that runs |

## When it fails

Sentry being down never slows or fails a request: errors are sent in the background, and what cannot be sent is lost there but still in your log.

| What you see | Why | Fix |
|---|---|---|
| Nothing arrives | `SENTRY_DSN` is empty where the app runs | Set it, and start the app again |
| Some errors are missing | They are `4xx`, or `sampleRate` left them out | Throw something unexpected to check |
| Errors have no `release` | Neither the option nor the variable is set | Set one when you build |

Traces are not sent. For those add [`@temenosjs/opentelemetry`](https://temenosjs.github.io/temenos/reference/plugins/opentelemetry).

## Testing

With no `SENTRY_DSN` in `.env.test`, tests send nothing. To check that an error is reported, give the app a tracker of your own:

```ts
it('an unexpected error reaches the tracker', async () => {
  const seen: unknown[] = []
  const tracker = { capture: (error: unknown) => seen.push(error) }
  const t = testApp(app, { overrides: [[ErrorTracker, tracker]] }) // nothing is sent to Sentry

  expect((await t.client.broken.get()).status).toBe(500)
  expect(seen).toHaveLength(1)
  await t.stop()
})
```

See the [errors guide](https://temenosjs.github.io/temenos/guides/errors#error-tracking).
