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

// @if auth=none
// Who may do what: this app has no logins, so every operation is 'public' (a service behind a
// gateway that checks the login). Once it has auth ('tmn add jwt'), tighten it: 'auth' = any
// logged-in user, 'admin' = that role. See the resource() guide for the rest.
export const {{camel}}Routes = resource({{camel}}, {
  prefix: '/{{name}}',
  access: { list: 'public', view: 'public', create: 'public', update: 'public', delete: 'public' },
})
// @else
// Who may do what: 'auth' = any logged-in user, 'admin' = that role. Writes start admin-only; open them
// deliberately ('auth', a role list, { owner: 'memberId' }). See the resource() guide for the rest.
export const {{camel}}Routes = resource({{camel}}, {
  prefix: '/{{name}}',
  access: { list: 'auth', view: 'auth', create: 'admin', update: 'admin', delete: 'admin' },
})
// @end
