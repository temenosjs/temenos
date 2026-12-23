import { join } from 'node:path'
import { buildPage } from '../user-dashboard/build-page'

const plugin = join(import.meta.dir, '../../plugins/devtools')

await buildPage({
  here: import.meta.dir,
  name: 'env-editor',
  what: 'The page of the env editor',
  plugin,
  out: join(plugin, 'src/ui'),
  // the look and the components are the user dashboard's
  shared: ['../user-dashboard/src/{components,lib}/**/*', '../user-dashboard/src/style.css'],
})
