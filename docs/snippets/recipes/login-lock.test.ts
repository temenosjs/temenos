import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { addAccount, app } from './login-lock'

// #region test
it('five wrong passwords lock the account, even for the right one', async () => {
  await addAccount('asha@example.com', 'a long passphrase')
  const t = testApp(app)
  const login = (password: string) => t.client.login.post({ email: 'asha@example.com', password })

  for (let i = 0; i < 5; i++) expect((await login('guess')).status).toBe(401)

  const locked = await login('a long passphrase')
  expect(locked.status).toBe(429)
  expect(locked.error?.value).toMatchObject({ code: 'LOCKED' })
  await t.stop()
})
// #endregion test
