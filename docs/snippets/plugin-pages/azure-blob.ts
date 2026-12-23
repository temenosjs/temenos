// #region app
// src/app.ts
import { azureBlob } from '@temenosjs/azure-blob'
import { createApp } from 'temenos'
import { env } from './config/env'
import { coverRoutes } from './modules/books/covers.routes'
export const app = createApp()
  .use(azureBlob({ container: env.AZURE_CONTAINER })) // AZURE_STORAGE_ACCOUNT, AZURE_STORAGE_KEY
  .use(coverRoutes)
// #endregion app
