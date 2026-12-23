// #region app
// src/app.ts
import { gcs } from '@temenosjs/gcs'
import { createApp } from 'temenos'
import { env } from './config/env'
import { coverRoutes } from './modules/books/covers.routes'
export const app = createApp()
  .use(gcs({ bucket: env.GCS_BUCKET })) // GCS_CREDENTIALS
  .use(coverRoutes)
// #endregion app
