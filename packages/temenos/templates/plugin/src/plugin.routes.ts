import { routes } from 'temenos'
import { {{Pascal}}Status } from './{{name}}.schema'
import { {{camel}}Service } from './{{name}}.service'

/** The plugin's routes, mounted under the app's `prefix` option. */
export const {{camel}}Routes = (prefix: string) =>
  routes(prefix, { tag: '{{title}}', public: true }).get('/status', () => {{camel}}Service.status(), {
    response: {{Pascal}}Status,
  })
