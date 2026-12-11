import { Cache, Storage } from '../plugins/contracts'
import { serviceProxy } from './proxy'

/**
 * Stores files through the installed `Storage` provider (local disk, S3-compatible).
 *
 * @example
 * const { key } = await storage.put(file, { folder: 'covers', private: true })
 */
export const storage = serviceProxy({
  service: 'storage',
  contract: Storage,
  methods: ['put', 'get', 'delete', 'signedUrl', 'presignUpload'],
  suggestion: 'Add a storage plugin to your app, for example app.use(s3({ bucket: "library" })).',
})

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
