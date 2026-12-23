// #region app
// src/app.ts
import { opentelemetry } from '@temenosjs/opentelemetry'
import { createApp } from 'temenos'
import { env } from './config/env'
import { loanRoutes } from './modules/loans/loans.jobs'

export const app = createApp()
  .use(
    opentelemetry({
      serviceName: 'library-api',
      serviceVersion: env.GIT_SHA,
      sampleRate: 0.1, // one request in ten; leave it out to trace every one
      logs: true, // send the log lines too, each linked to its trace
    }),
  ) // first, so everything after it is traced. OTEL_EXPORTER_OTLP_ENDPOINT
  .use(loanRoutes)
// #endregion app
