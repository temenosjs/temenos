// createApp() put together one part at a time, in the order create-app.ts installs them, to see what
// each part costs. PART names the last one installed. Imports the framework's internals on purpose:
// nothing public takes these parts out.
import { drizzle } from '@temenosjs/drizzle'
import { eq } from 'drizzle-orm'
import { Elysia } from 'elysia'
import { createApp, database, routes } from 'temenos'
import { resolveConfig } from '../../../packages/temenos/src/app/config'
import { resolveUser } from '../../../packages/temenos/src/elysia/auth'
import { bodyLimits } from '../../../packages/temenos/src/elysia/body-limit'
import { requestContext } from '../../../packages/temenos/src/elysia/context'
import { errorHandler } from '../../../packages/temenos/src/elysia/errors'
import { responseDefaults } from '../../../packages/temenos/src/elysia/response'
import { securityDefaults } from '../../../packages/temenos/src/elysia/security'
import { requestTimeout } from '../../../packages/temenos/src/elysia/timeout'
import { validationDefaults } from '../../../packages/temenos/src/elysia/validation'
import { books, db as client } from './db'
import { BookId, digits } from './schemas'

const config = resolveConfig({})
type Step = (app: Elysia) => unknown

const STEPS: [name: string, step: Step][] = [
  ['plain', (app) => app],
  ['context', (app) => app.use(requestContext)],
  ['timeout', (app) => app.use(requestTimeout).use(responseDefaults)],
  ['errors', (app) => resolveUser(validationDefaults(app)).use(errorHandler)],
  ['security', (app) => bodyLimits(securityDefaults(app, config), config)],
]

const part = process.env.PART ?? 'plain'
const port = Number(process.env.PORT ?? 3000)
const hello = () => ({ message: 'hello' })
const find = async (from: typeof client, id: number) =>
  (await from.select().from(books).where(eq(books.id, id)))[0] ?? null

const upTo = STEPS.findIndex(([name]) => name === part)
if (upTo >= 0) {
  const app = STEPS.slice(0, upTo + 1).reduce((a, [, step]) => step(a) as Elysia, new Elysia())
  app
    .get('/hello', hello)
    .get('/books/:id', ({ params }) => find(client, Number(params.id)), { params: digits })
    .listen(port)
} else if (['services', 'ratelimit', 'log', 'query'].includes(part)) {
  // the rest of createApp(); `query` sends its query through database()
  const db = part === 'query' ? database(client) : client
  const app = createApp({
    security: { rateLimit: part === 'services' ? false : { max: 1e9, per: '1h' } },
    logger: { level: part === 'log' ? 'info' : 'warn' },
  })
  if (part === 'query') app.use(drizzle(database(client)))
  app
    .use(
      routes('', { public: true })
        .get('/hello', hello)
        .get('/books/:id', ({ params }) => find(db, params.id), BookId),
    )
    .listen(port)
} else throw new Error(`unknown PART '${part}'`)
