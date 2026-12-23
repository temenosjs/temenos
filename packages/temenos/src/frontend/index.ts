/**
 * Connects a site made with any kit (Next.js, TanStack Start, Astro, SvelteKit, Nuxt, React Router,
 * SolidStart, Vite) to a Temenos JS API: `apiClient()` for typed calls from pages, `apiProxy()` for
 * the site's own `/api` route, `unwrap()` for data or a thrown `ApiError`. `tmn client <folder>`
 * writes the files that use them (ADR-181). Runs in browsers, Node, Bun and edge runtimes, and
 * imports nothing of the API.
 */
export {
  type ApiClient,
  type ApiClientOptions,
  type ApiData,
  type ApiTypes,
  apiClient,
  type ExtraHeaders,
  type RequestLike,
} from './client'
export { type ApiAnswer, ApiError, isApiError, unwrap } from './error'
export { type ApiProxyOptions, type ApiProxyRequest, apiProxy } from './proxy'
