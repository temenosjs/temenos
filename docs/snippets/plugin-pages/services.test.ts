import { expect, it } from 'bun:test'
import { load } from './test-env'

it('the broker pages are apps of the loans service', async () => {
  const { app: onNats } = await load(() => import('./nats'))
  const { app: onPostgres } = await load(() => import('./broker-postgres'))
  for (const app of [onNats, onPostgres])
    expect(app.routes.some((r) => r.path.startsWith('/loans'))).toBe(true)
})
