// #region app
// src/app.ts
import { s3 } from '@temenosjs/s3'
import { createApp } from 'temenos'
import { env } from './config/env'
import { coverRoutes } from './modules/books/covers.routes'
export const app = createApp()
  .use(s3({ bucket: env.S3_BUCKET, region: 'ap-south-1' })) // S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
  .use(coverRoutes)
// #endregion app
