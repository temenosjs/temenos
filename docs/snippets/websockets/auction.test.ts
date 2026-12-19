import { afterEach, beforeEach, expect, it } from 'bun:test'
import { type TestApp, testApp } from 'temenos/testing'
import { app } from './auction'

let t: TestApp<typeof app>
beforeEach(() => {
  t = testApp(app)
})
afterEach(() => t.stop())

// #region test
it('every bidder on the lot sees a higher bid; a lower one is refused to its sender only', async () => {
  const asha = await t.socket('/auctions/lots/folio-1', { user: 'asha' })
  expect(await asha.next()).toEqual({ lotId: 'folio-1', highest: null })
  const ravi = await t.socket('/auctions/lots/folio-1', { user: 'ravi' })
  await ravi.next() // its own first state

  asha.send({ amount: 120 })
  expect(await ravi.next('bid')).toEqual({ lotId: 'folio-1', memberId: 'asha', amount: 120 })

  ravi.send({ amount: 100 })
  expect(await ravi.next()).toMatchObject({ error: { code: 'BID_TOO_LOW', statusCode: 409 } })
})
// #endregion test
