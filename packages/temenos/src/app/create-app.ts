import { Elysia } from 'elysia'
import { resolveUser } from '../elysia/auth'
import { requestContext } from '../elysia/context'
import { errorHandler } from '../elysia/errors'
import { responseDefaults } from '../elysia/response'
import { requestTimeout } from '../elysia/timeout'
import { validationDefaults } from '../elysia/validation'
import { type CreateAppOptions, resolveConfig, setAppConfig } from './config'

/**
 * Creates the application: an Elysia instance with Temenos's defaults already installed.
 * Mount modules and plugins with `.use()`, and export the type of the result for Eden clients.
 *
 * @example
 * import { createApp } from 'temenos'
 *
 * export const app = createApp({ timezone: 'Asia/Kolkata' })
 *   .get('/ping', () => 'pong')
 *
 * export type App = typeof app
 */
export function createApp(options: CreateAppOptions = {}) {
  const config = resolveConfig(options)
  const base = new Elysia().use(requestContext).use(requestTimeout).use(responseDefaults)
  const app = resolveUser(validationDefaults(base)).use(errorHandler)
  setAppConfig(app, config)
  return app
}
