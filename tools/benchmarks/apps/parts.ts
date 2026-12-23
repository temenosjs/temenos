// createApp() put together one part at a time, in the order create-app.ts installs them, to see what
// each part costs. PART names the last one installed. Imports the framework's internals on purpose:
// nothing public takes these parts out.
import { Elysia } from 'elysia'
import { createApp, routes } from 'temenos'
import { resolveConfig } from '../../../packages/temenos/src/app/config'
import { resolveUser } from '../../../packages/temenos/src/elysia/auth'
import { bodyLimits } from '../../../packages/temenos/src/elysia/body-limit'
import { requestContext } from '../../../packages/temenos/src/elysia/context'
import { errorHandler } from '../../../packages/temenos/src/elysia/errors'
import { responseDefaults } from '../../../packages/temenos/src/elysia/response'
import { securityDefaults } from '../../../packages/temenos/src/elysia/security'
import { requestTimeout } from '../../../packages/temenos/src/elysia/timeout'
import { validationDefaults } from '../../../packages/temenos/src/elysia/validation'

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

const upTo = STEPS.findIndex(([name]) => name === part)
if (upTo >= 0) {
  const app = STEPS.slice(0, upTo + 1).reduce((a, [, step]) => step(a) as Elysia, new Elysia())
  app.get('/hello', hello).listen(port)
} else if (['services', 'ratelimit', 'log'].includes(part)) {
  // the rest of createApp()
  const app = createApp({
    security: { rateLimit: part === 'services' ? false : { max: 1e9, per: '1h' } },
    logger: { level: part === 'log' ? 'info' : 'warn' },
  })
  app.use(routes('', { public: true }).get('/hello', hello)).listen(port)
} else throw new Error(`unknown PART '${part}'`)
