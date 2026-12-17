import { createApp, routes, storage, t } from 'temenos'

const photos = new Map<string, string>() // memberId -> storage key: a column in a real app

// #region photo
export const photoRoutes = routes('/me/photo', { tag: 'Members' })
  .put(
    '/',
    async ({ body, user }) => {
      const me = user.id
      // put() checks the real bytes, not just the name or the declared type
      const stored = await storage.put(body.photo, {
        folder: 'photos',
        allow: ['image/png', 'image/jpeg'],
        maxSize: '2mb',
      })
      const old = photos.get(me)
      photos.set(me, stored.key)
      if (old) await storage.delete(old) // after the new one is saved, never before
      return { url: await storage.signedUrl(stored.key, { expiresIn: 600 }) }
    },
    {
      body: t.Object({ photo: t.File({ type: ['image/png', 'image/jpeg'], maxSize: '2m' }) }),
      bodyLimit: '3mb',
    },
  )
  // a link that works for 10 minutes: the bucket itself stays private
  .get('/', async ({ user }) => {
    const key = photos.get(user.id)
    return { url: key ? await storage.signedUrl(key, { expiresIn: 600 }) : null }
  })
// #endregion photo

export const app = createApp().use(photoRoutes)
