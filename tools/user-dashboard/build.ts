import { join } from 'node:path'
import { buildPage } from './build-page'

const plugin = join(import.meta.dir, '../../plugins/better-auth')

await buildPage({
  here: import.meta.dir,
  name: 'user-dashboard',
  what: 'The page of the user dashboard (`betterAuth(auth, { dashboard })`)',
  plugin,
  out: join(plugin, 'src/dashboard/ui'),
})
