// Becomes fines.test.ts in the generated app (scripts/e2e.sh); named so the repo's own `bun test` skips it.
import { expect, it } from 'bun:test'
import { testModule } from 'temenos/testing'
import { finesRoutes } from './fines.routes'

it('reads a fine by id', async () => {
  const t = testModule(finesRoutes)
  const response = await t.request('/fines/7')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ id: 7, memberId: 'm1', amount: 5 })
  await t.stop()
})
