import type { AnyElysia } from 'elysia'
import { ForbiddenException, NotFoundException } from '../errors'
import type { Registry } from '../plugins/registry'
import { localStorageOf, usesLocalStorage } from '../storage'
import { STORAGE_ROUTE } from '../storage/local'

/** Types a browser would run if served inline: always downloaded instead. */
const DOWNLOAD_ONLY =
  /^(text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml)/

/**
 * Serves the local storage provider's files at `/_storage/<key>`: private ones need the signed
 * `expires` and `sig` from `storage.signedUrl()`. Only active while the app has no storage plugin;
 * with one, this answers 404. Hidden from the OpenAPI document.
 */
export function storageRoute<const App extends AnyElysia>(app: App, registry: Registry): App {
  return app.get(
    `${STORAGE_ROUTE}/*`,
    async ({ params, query }) => {
      if (!usesLocalStorage(registry)) throw new NotFoundException()
      const local = localStorageOf(registry)
      const key = decodeURIComponent((params as Record<string, string>)['*'] ?? '')
      let meta: Awaited<ReturnType<typeof local.meta>>
      try {
        meta = await local.meta(key)
      } catch {
        throw new NotFoundException()
      }
      if (!meta) throw new NotFoundException()
      if (meta.private) {
        const q = query as Record<string, string | undefined>
        const verdict = local.verify(key, q.expires ?? null, q.sig ?? null)
        if (verdict === 'expired') throw new ForbiddenException('This link has expired')
        if (verdict !== 'ok') throw new ForbiddenException('This link is not valid')
      }
      const blob = await local.get(key)
      if (!blob) throw new NotFoundException()
      const download = DOWNLOAD_ONLY.test(meta.contentType)
      return new Response(blob, {
        headers: {
          'content-type': meta.contentType,
          'content-length': String(blob.size),
          'x-content-type-options': 'nosniff',
          // files are meant for <img>/<video> on the frontend's own origin; the app default
          // `same-origin` would block those (a signed URL still guards private ones)
          'cross-origin-resource-policy': 'cross-origin',
          'cache-control': meta.private ? 'private, no-store' : 'public, max-age=3600',
          ...(download && { 'content-disposition': 'attachment' }),
        },
      })
    },
    { detail: { hide: true } },
  ) as unknown as App
}
