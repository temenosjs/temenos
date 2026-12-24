// #region routes
// src/modules/books/covers.routes.ts
import { routes, storage, t } from 'temenos'

export const coverRoutes = routes('/covers')
  .post(
    '/',
    async ({ body }) => {
      const { key, size } = await storage.put(body.file, {
        folder: 'covers',
        allow: ['image/png', 'image/jpeg'], // checked on the file's real bytes
        maxSize: '5mb',
      })
      return { key, size } // save the key with the book: it is how you find the file again
    },
    { body: t.Object({ file: t.File({ maxSize: '5m' }) }), bodyLimit: '6mb' },
  )
  .get(
    '/link',
    async ({ query }) => ({ url: await storage.signedUrl(query.key, { expiresIn: '10m' }) }),
    // the whole shape of a key that storage.put made: a pattern left open at the end would accept any path
    { query: t.Object({ key: t.String({ pattern: '^covers/[0-9a-f-]{36}\\.(png|jpg)$' }) }) },
  )
// #endregion routes
