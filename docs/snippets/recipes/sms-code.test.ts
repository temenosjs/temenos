import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './sms-code'

// #region test
it('a code sent by SMS logs in once, and a wrong code does not', async () => {
  const t = testApp(app)
  const phone = '+919876543210'
  expect((await t.client.login.code.post({ phone })).status).toBe(201)

  await t.queue.run('sms-send')
  const code = String(t.sms.sent[0]?.variables?.code)

  const wrong = await t.client.login.code.verify.post({
    phone,
    code: code === '000000' ? '111111' : '000000',
  })
  expect(wrong.error?.value).toMatchObject({ code: 'WRONG_CODE' })

  const right = await t.client.login.code.verify.post({ phone, code })
  expect(right.data?.token).toBeString()

  const again = await t.client.login.code.verify.post({ phone, code })
  expect(again.status).toBe(401) // used up
  await t.stop()
})
// #endregion test
