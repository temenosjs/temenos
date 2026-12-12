import { resource } from '@temenos/drizzle'
import { {{camel}} } from './{{name}}.schema'

// Who may do what: 'auth' = any logged-in user, 'admin' = that role. See the resource() guide for the rest.
export const {{camel}}Routes = resource({{camel}}, {
  prefix: '/{{name}}',
  access: { list: 'auth', view: 'auth', create: 'auth', update: 'auth', delete: 'admin' },
})
