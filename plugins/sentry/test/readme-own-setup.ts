// The README's "set Sentry up yourself" example, kept here so it is type-checked.
// #region own-setup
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
// #endregion own-setup
