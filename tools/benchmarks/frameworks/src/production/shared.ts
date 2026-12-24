// What a production app of any of these frameworks sets up beside it: Redis, a logger, metrics.
import { createSecretKey } from 'node:crypto'
import { Redis } from 'ioredis'
import { pino } from 'pino'
import client from 'prom-client'
import { findBook } from '../database.js'

export const JWT_SECRET = process.env.JWT_SECRET as string
/**
 * For `jsonwebtoken` and what is built on it. Given a string, it first tries to read a public key from
 * it on every request, which takes longer than the check itself.
 */
export const jwtKey = createSecretKey(Buffer.from(JWT_SECRET))
export const RATE_LIMIT = { max: 1e9, windowMs: 3_600_000 }
export const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/9', {
  lazyConnect: Boolean(process.versions.bun),
  // commands of requests handled together go out together, as Bun's client does by itself
  enableAutoPipelining: true,
})

/** Lines are written together and without waiting, which takes less time than Pino's default. */
export const destination = pino.destination({ sync: false })

/** One short line per request. The default of the pino packages prints every header, which costs more. */
export const logOptions = {
  serializers: {
    req: (req: { id: unknown; method: string; url: string }) => ({
      id: req.id,
      method: req.method,
      url: req.url,
    }),
    res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
  },
}

const durations = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Requests, by method, route and status',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
})
export const measure = (method: string, route: string, status: number, started: number) =>
  durations.labels(method, route, String(status)).observe((performance.now() - started) / 1000)
export const metricsText = () => client.register.metrics()

interface Cache {
  get(key: string): Promise<string | null>
  set(key: string, value: string, px: 'PX', ms: number): Promise<unknown>
}
/** A book from Redis, or from Postgres and then kept for a minute. */
export async function cachedBook(id: number, cache: Cache = redis) {
  const found = await cache.get(`frameworks:book:${id}`)
  if (found !== null) return JSON.parse(found)
  const book = await findBook(id)
  if (book) await cache.set(`frameworks:book:${id}`, JSON.stringify(book), 'PX', 60_000)
  return book
}
