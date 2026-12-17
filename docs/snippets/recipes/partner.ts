import { cache, circuitBreaker, createApp, http, routes, t } from 'temenos'

// #region partner
// one client for the partner: its address and a 3 second timeout; a GET is retried on its own
const openLibrary = http.create({ baseUrl: 'https://covers.example.com/v1', timeout: '3s' })

// after 5 failures, stop calling for 30 seconds instead of making every member wait
const fetchCover = circuitBreaker(
  async (isbn: string) => (await openLibrary.get(`/covers/${isbn}`)).json<{ url: string }>(),
  { name: 'covers', failures: 5, resetAfter: '30s' },
)

export const coverRoutes = routes('/books', { public: true }).get(
  '/:isbn/cover',
  async ({ params }) => {
    const key = `cover:${params.isbn}`
    try {
      const cover = await fetchCover(params.isbn)
      await cache.set(key, cover.url, { ttl: '7d' }) // remembered for the bad days
      return { url: cover.url, fresh: true }
    } catch {
      // the partner is slow or down: the last good answer, or a placeholder
      return { url: (await cache.get<string>(key)) ?? '/img/no-cover.svg', fresh: false }
    }
  },
  { params: t.Object({ isbn: t.String({ pattern: '^[0-9]{10,13}$' }) }) },
)
// #endregion partner

export const app = createApp().use(coverRoutes)
