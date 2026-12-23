import { randomUUID } from 'node:crypto'
import helmet from '@fastify/helmet'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import Fastify, { LogController } from 'fastify'
import { bookPage, borrow, findBook } from '../database.js'
import { answer, Book, BookPage, Id, integer, Loan, Page, string } from '../fastify-schemas.js'
import { port } from '../schemas.js'
import {
  cachedBook,
  destination,
  JWT_SECRET,
  logOptions,
  measure,
  metricsText,
  RATE_LIMIT,
  redis,
} from './shared.js'

// Fastify's own logger writes two lines per request; one, like the others, is less work for it
const app = Fastify({
  logger: { ...logOptions, stream: destination },
  logController: new LogController({ disableRequestLogging: true }),
  genReqId: (req) => (req.headers['x-request-id'] as string) ?? randomUUID(),
})
app.get('/hello', async () => ({ message: 'hello' }))
app.get('/metrics', () => metricsText())

app.register(async (api) => {
  api.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id)
  })
  api.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url ?? 'other'
    measure(request.method, route, reply.statusCode, performance.now() - reply.elapsedTime)
    request.log.info(
      { req: request, res: reply, responseTime: reply.elapsedTime },
      'request completed',
    )
  })
  await api.register(helmet)
  await api.register(rateLimit, { max: RATE_LIMIT.max, timeWindow: RATE_LIMIT.windowMs, redis })
  // the cache of verified tokens is off by default; on, it does what @temenosjs/jwt does
  await api.register(jwt, {
    secret: JWT_SECRET,
    verify: { algorithms: ['HS256'], cache: 10_000, cacheTTL: 30_000 },
  })
  api.addHook('onRequest', (request) => request.jwtVerify())
  const member = (request: { user: unknown }) => (request.user as { sub: string }).sub

  api.get('/me', { schema: { response: { 200: answer({ id: string }) } } }, async (request) => ({
    id: member(request),
  }))
  api.get<{ Params: { id: number } }>(
    '/books/:id',
    { schema: { params: Id, response: { 200: Book } } },
    async ({ params }, reply) => (await findBook(params.id)) ?? reply.callNotFound(),
  )
  api.get<{ Params: { id: number } }>(
    '/books/:id/cached',
    { schema: { params: Id, response: { 200: Book } } },
    async ({ params }, reply) => (await cachedBook(params.id)) ?? reply.callNotFound(),
  )
  api.get<{ Querystring: { page: number } }>(
    '/books',
    { schema: { querystring: Page, response: { 200: BookPage } } },
    ({ query }) => bookPage(query.page),
  )
  api.post<{ Body: { title: string; days: number } }>(
    '/loans',
    { schema: { body: Loan, response: { 201: answer({ title: string, days: integer }) } } },
    async (request, reply) => {
      reply.code(201)
      return borrow(member(request), request.body)
    },
  )
})
await app.listen({ port })
