import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { bodyParser } from '@koa/bodyparser'
import Router from '@koa/router'
import Koa from 'koa'
import helmet from 'koa-helmet'
import jwt from 'koa-jwt'
// @ts-expect-error: the package has no types
import logger from 'koa-pino-logger'
import ratelimit from 'koa-ratelimit'
import { ZodError } from 'zod'
import { bookPage, borrow, findBook } from '../database.js'
import { Id, Loan, Page, port } from '../schemas.js'
import {
  cachedBook,
  destination,
  jwtKey,
  logOptions,
  measure,
  metricsText,
  RATE_LIMIT,
  redis,
} from './shared.js'

const open = new Router()
open.get('/hello', (ctx) => {
  ctx.body = { message: 'hello' }
})
open.get('/metrics', async (ctx) => {
  ctx.body = await metricsText()
})

const router = new Router()
router.get('/me', (ctx) => {
  ctx.body = { id: ctx.state.user.sub }
})
router.get('/books/:id', async (ctx) => {
  ctx.body = (await findBook(Id.parse(ctx.params).id)) ?? ctx.throw(404)
})
router.get('/books/:id/cached', async (ctx) => {
  ctx.body = (await cachedBook(Id.parse(ctx.params).id)) ?? ctx.throw(404)
})
router.get('/books', async (ctx) => {
  ctx.body = await bookPage(Page.parse(ctx.query).page)
})
router.post('/loans', async (ctx) => {
  ctx.status = 201
  ctx.body = await borrow(ctx.state.user.sub, Loan.parse(ctx.request.body))
})

const app = new Koa()
app.use(open.routes())
app.use(async (ctx, next) => {
  const started = performance.now()
  try {
    await next()
  } catch (error) {
    ctx.status = error instanceof ZodError ? 422 : ((error as { status?: number }).status ?? 500)
    ctx.body = { error: ctx.status === 500 ? 'Request failed' : (error as Error).message }
  }
  measure(ctx.method, String(ctx._matchedRoute ?? 'other'), ctx.status, started)
})
app.use(
  logger({
    ...logOptions,
    stream: destination,
    genReqId: (req: IncomingMessage, res: ServerResponse) => {
      const id = req.headers['x-request-id'] ?? randomUUID()
      res.setHeader('x-request-id', id)
      return id
    },
  }),
)
app.use(helmet())
app.use(
  ratelimit({
    driver: 'redis',
    db: redis as never,
    duration: RATE_LIMIT.windowMs,
    max: RATE_LIMIT.max,
    id: (ctx) => ctx.ip,
  }),
)
app.use(jwt({ secret: jwtKey as never, algorithms: ['HS256'] }))
app.use(bodyParser({ jsonLimit: '1mb' }))
app.use(router.routes())
app.listen(port)
