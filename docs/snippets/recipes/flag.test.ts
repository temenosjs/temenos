import { expect, it } from 'bun:test'
import { Flags } from 'temenos'
import { memoryFlags, testApp } from 'temenos/testing'
import { app } from './flag'

// #region test
it('the waiver button shows only while the flag is on', async () => {
  const off = testApp(app)
  expect((await off.as('asha').fines.mine.get()).data?.canAskForWaiver).toBe(false)
  await off.stop()

  const on = testApp(app, { overrides: [[Flags, memoryFlags({ 'fine-waiver': true })]] })
  expect((await on.as('asha').fines.mine.get()).data?.canAskForWaiver).toBe(true)
  await on.stop()
})
// #endregion test
