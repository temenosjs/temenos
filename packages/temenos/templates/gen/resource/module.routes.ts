// @if database=postgres
import { resource } from '@temenosjs/drizzle'
// @end
// @if database=mysql
import { resource } from '@temenosjs/drizzle/mysql'
// @end
// @if database=sqlite
import { resource } from '@temenosjs/drizzle/sqlite'
// @end
import { {{camel}} } from './{{name}}.schema'

// Who may do what: 'auth' = any logged-in user, 'admin' = that role. See the resource() guide for the rest.
export const {{camel}}Routes = resource({{camel}}, {
  prefix: '/{{name}}',
  access: { list: 'auth', view: 'auth', create: 'auth', update: 'auth', delete: 'admin' },
})
