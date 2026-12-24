import { randomUUID } from 'node:crypto'
import express, { type ErrorRequestHandler, type RequestHandler } from 'express'
import { rateLimit } from 'express-rate-limit'
import helmet from 'helmet'
import jsonwebtoken from 'jsonwebtoken'
import { pinoHttp } from 'pino-http'
import { RedisStore } from 'rate-limit-redis'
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

const login: RequestHandler = (req, res, next) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? ''
    res.locals.member = jsonwebtoken.verify(token, jwtKey, { algorithms: ['HS256'] }).sub
    next()
  } catch {
    res.status(401).json({ error: 'Unauthorized' })
  }
}
const metrics: RequestHandler = (req, res, next) => {
  const started = performance.now()
  res.on('finish', () => measure(req.method, req.route?.path ?? 'other', res.statusCode, started))
  next()
}

const app = express()
// a hash of every answer, which the other frameworks do not make
app.set('etag', false)
app.get('/hello', (_req, res) => {
  res.json({ message: 'hello' })
})
app.get('/metrics', async (_req, res) => {
  res.type('text/plain').send(await metricsText())
})
app.use(metrics)
app.use(
  pinoHttp({
    ...logOptions,
    stream: destination,
    genReqId: (req, res) => {
      const id = req.headers['x-request-id'] ?? randomUUID()
      res.setHeader('x-request-id', id)
      return id
    },
  }),
)
app.use(helmet())
app.use(
  rateLimit({
    windowMs: RATE_LIMIT.windowMs,
    limit: RATE_LIMIT.max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new RedisStore({
      prefix: 'express:',
      sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as never,
    }),
  }),
)
app.use(login)
app.use(express.json({ limit: '1mb' }))

app.get('/me', (_req, res) => {
  res.json({ id: res.locals.member })
})
app.get('/books/:id', async (req, res) => {
  const book = await findBook(Id.parse(req.params).id)
  if (book) res.json(book)
  else res.status(404).json({ error: 'Not found' })
})
app.get('/books/:id/cached', async (req, res) => {
  const book = await cachedBook(Id.parse(req.params).id)
  if (book) res.json(book)
  else res.status(404).json({ error: 'Not found' })
})
app.get('/books', async (req, res) => {
  res.json(await bookPage(Page.parse(req.query).page))
})
app.post('/loans', async (req, res) => {
  res.status(201).json(await borrow(res.locals.member, Loan.parse(req.body)))
})
const onError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ZodError) res.status(422).json({ error: error.issues })
  else res.status(error.status ?? 500).json({ error: 'Request failed' })
}
app.use(onError)
app.listen(port)
