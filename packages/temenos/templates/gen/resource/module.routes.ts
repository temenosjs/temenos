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

// Who may do what: 'auth' = any logged-in user, 'admin' = that role. Writes start admin-only; open them
// deliberately ('auth', a role list, { owner: 'memberId' }). See the resource() guide for the rest.
export const {{camel}}Routes = resource({{camel}}, {
  prefix: '/{{name}}',
  access: { list: 'auth', view: 'auth', create: 'admin', update: 'admin', delete: 'admin' },
})
