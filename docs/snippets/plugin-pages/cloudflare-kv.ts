// #region app
// src/app.ts
import { cloudflareKv } from '@temenosjs/cloudflare-kv'
import { createApp } from 'temenos'
import { catalogRoutes } from './modules/books/catalog.routes'

export const app = createApp()
  .use(
    cloudflareKv({
      accountId: '0123456789abcdef0123456789abcdef',
      namespaceId: 'fedcba9876543210fedcba9876543210',
    }), // CLOUDFLARE_API_TOKEN
  )
  .use(catalogRoutes)
// #endregion app
