import { routes, t } from 'temenos'
import { {{Pascal}}Item } from './{{name}}.schema'
import { {{camel}}Service } from './{{name}}.service'

export const {{camel}}Routes = routes('/{{name}}', { tag: '{{title}}' })
  .get('/', () => {{camel}}Service.list(), { response: t.Array({{Pascal}}Item) })
