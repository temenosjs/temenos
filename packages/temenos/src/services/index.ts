import { Cache } from '../plugins/contracts'
import { serviceProxy } from './proxy'

/**
 * Caches values through the installed `Cache` provider (memory, Redis).
 *
 * @example
 * await cache.set('catalog', books, { ttl: 60 })
 */
export const cache = serviceProxy({
  service: 'cache',
  contract: Cache,
  methods: ['get', 'set', 'delete'],
  suggestion: 'Add a cache plugin to your app, for example app.use(redis({ url: env.REDIS_URL })).',
})
