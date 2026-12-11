import { createApp, routes, storage, t } from 'temenos'

// #region upload
export const coverRoutes = routes('/covers').post(
  '/',
  async ({ body }) => {
    // t.File checks the declared type early; put() checks the real bytes and the size again
    const stored = await storage.put(body.file, {
      folder: 'covers',
      allow: ['image/png', 'image/jpeg'],
      maxSize: '5mb',
    })
    // keep stored.key (a column on the book); hand out a link that expires
    return { key: stored.key, url: await storage.signedUrl(stored.key, { expiresIn: 600 }) }
  },
  {
    body: t.Object({ file: t.File({ type: ['image/png', 'image/jpeg'], maxSize: '5m' }) }),
    bodyLimit: '6mb',
  },
)

export const app = createApp().use(coverRoutes)
// #endregion upload
