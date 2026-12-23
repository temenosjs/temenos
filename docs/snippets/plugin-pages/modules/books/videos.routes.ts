// #region routes
// src/modules/books/videos.routes.ts
import { errors, routes, storage, t } from 'temenos'

export const VideoError = errors({
  NOT_UPLOADED: [404, 'Upload the file first'],
  TOO_LARGE: [413, 'A video is at most 50 MB'],
})

export const videoRoutes = routes('/videos', { errors: VideoError })
  // 1. the client asks for an address and sends the file there with an HTTP PUT
  .post('/upload', () =>
    storage.presignUpload({ folder: 'videos', contentType: 'video/mp4', expiresIn: '10m' }),
  )
  // 2. then it tells you, and you check what arrived
  .post(
    '/confirm',
    async ({ body }) => {
      const file = await storage.get(body.key)
      if (!file) throw VideoError.NOT_UPLOADED()
      if (file.size > 50_000_000) {
        await storage.delete(body.key)
        throw VideoError.TOO_LARGE()
      }
      return { key: body.key, size: file.size }
    },
    { body: t.Object({ key: t.String({ pattern: '^videos/' }) }) },
  )
// #endregion routes
