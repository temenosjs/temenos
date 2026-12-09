import { Cache, Mail, Sms, Storage } from '../plugins/contracts'
import { serviceProxy } from './proxy'

/**
 * Sends email through the installed `Mail` provider (Resend, SES, SMTP, ...).
 *
 * @example
 * import { mail } from 'temenos'
 *
 * await mail.send({ to: member.email, subject: 'Your book is due', html: '<p>...</p>' })
 */
export const mail = serviceProxy({
  service: 'mail',
  contract: Mail,
  methods: ['send'],
  suggestion:
    'Add a mail plugin to your app, for example app.use(resend({ from: "library@example.com" })).',
})

/**
 * Sends text messages through the installed `Sms` provider (MSG91, Twilio, ...).
 *
 * @example
 * await sms.send({ to: member.phone, template: 'due-reminder', variables: { title } })
 */
export const sms = serviceProxy({
  service: 'sms',
  contract: Sms,
  methods: ['send'],
  suggestion: 'Add an SMS plugin to your app, for example app.use(msg91({ senderId: "LIBRARY" })).',
})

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
