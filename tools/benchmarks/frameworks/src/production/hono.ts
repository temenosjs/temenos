import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { jwt } from 'hono/jwt'
import { requestId } from 'hono/request-id'
import { routePath } from 'hono/route'
import { secureHeaders } from 'hono/secure-headers'
import { pinoLogger } from 'hono-pino'
import { RedisStore, rateLimiter } from 'hono-rate-limiter'
import { pino } from 'pino'
import { bookPage, borrow, findBook } from '../database.js'
import { Id, Loan, Page } from '../schemas.js'
import { serve } from '../serve-hono.js'
import {
  cachedBook,
  destination,
  redis as ioredis,
  JWT_SECRET,
  measure,
  metricsText,
  RATE_LIMIT,
} from './shared.js'

/** ioredis on Node, and Bun's own client on Bun, with the few commands used here. */
async function connect() {
  if (!process.versions.bun) return ioredis
  const client = new Bun.RedisClient(process.env.REDIS_URL)
  return {
    get: (key: string) => client.get(key),
    set: (key: string, value: string, px: 'PX', ms: number) => client.set(key, value, px, ms),
    script: (_: 'LOAD', script: string) => client.send('SCRIPT', ['LOAD', script]),
    evalsha: (sha: string, keys: number, ...rest: string[]) =>
      client.send('EVALSHA', [sha, String(keys), ...rest]),
    decr: (key: string) => client.decr(key),
    del: (key: string) => client.del(key),
  }
}
const redis = (await connect()) as typeof ioredis

const { getConnInfo } = process.versions.bun
  ? await import('@hono/bun')
  : await import('@hono/node-server/conninfo')

const app = new Hono<{ Variables: { jwtPayload: { sub: string } } }>()
app.get('/hello', (c) => c.json({ message: 'hello' }))
app.get('/metrics', async (c) => c.text(await metricsText()))
app.use(async (c, next) => {
  const started = performance.now()
  await next()
  measure(c.req.method, routePath(c, -1), c.res.status, started)
})
app.use(requestId())
app.use(
  pinoLogger({
    pino: pino(destination),
    http: {
      reqId: () => crypto.randomUUID(),
      onReqBindings: (c) => ({
        req: { id: c.get('requestId' as never), method: c.req.method, url: c.req.path },
      }),
      onResBindings: (c) => ({ res: { statusCode: c.res.status } }),
    },
  }),
)
app.use(secureHeaders())
app.use(
  rateLimiter({
    windowMs: RATE_LIMIT.windowMs,
    limit: RATE_LIMIT.max,
    keyGenerator: (c) => getConnInfo(c).remote.address ?? '',
    store: new RedisStore({
      prefix: 'hono:',
      client: {
        scriptLoad: (script) => redis.script('LOAD', script) as Promise<string>,
        evalsha: (sha, keys, args) =>
          redis.evalsha(sha, keys.length, ...keys, ...(args as string[])) as Promise<never>,
        decr: (key) => redis.decr(key),
        del: (key) => redis.del(key),
      },
    }) as never,
  }),
)
// a key made once: given a string, it would make one on every request
const key = await crypto.subtle.importKey(
  'raw',
  new TextEncoder().encode(JWT_SECRET),
  { name: 'HMAC', hash: 'SHA-256' },
  false,
  ['verify'],
)
app.use(jwt({ secret: key, alg: 'HS256' }))
app.use(bodyLimit({ maxSize: 1024 * 1024 }))

app.get('/me', (c) => c.json({ id: c.get('jwtPayload').sub }))
app.get('/books/:id', zValidator('param', Id), async (c) => {
  const book = await findBook(c.req.valid('param').id)
  return book ? c.json(book) : c.json({ error: 'Not found' }, 404)
})
app.get('/books/:id/cached', zValidator('param', Id), async (c) => {
  const book = await cachedBook(c.req.valid('param').id, redis)
  return book ? c.json(book) : c.json({ error: 'Not found' }, 404)
})
app.get('/books', zValidator('query', Page), async (c) =>
  c.json(await bookPage(c.req.valid('query').page)),
)
app.post('/loans', zValidator('json', Loan), async (c) =>
  c.json(await borrow(c.get('jwtPayload').sub, c.req.valid('json')), 201),
)
app.onError((error, c) =>
  error instanceof HTTPException
    ? c.json({ error: error.message || 'Unauthorized' }, error.status)
    : c.json({ error: 'Request failed' }, 500),
)
await serve(app.fetch)
