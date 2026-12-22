import { join } from 'node:path'
import { buildPage } from '../user-dashboard/build-page'

const plugin = join(import.meta.dir, '../../plugins/jobs-dashboard')

await buildPage({
  here: import.meta.dir,
  name: 'jobs-dashboard',
  what: 'The page of the job dashboard',
  plugin,
  out: join(plugin, 'src/ui'),
  // the look and the components are the user dashboard's
  shared: ['../user-dashboard/src/{components,lib}/**/*', '../user-dashboard/src/style.css'],
})
