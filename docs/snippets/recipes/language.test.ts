import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './language'

// #region test
it('the error message follows Accept-Language; the code never changes', async () => {
  const t = testApp(app)
  const borrow = (language: string) =>
    t.request('/loans', {
      method: 'POST',
      user: 'asha',
      headers: { 'content-type': 'application/json', 'accept-language': language },
      body: JSON.stringify({ title: 'Malgudi Days' }),
    })
  expect(await (await borrow('hi-IN,hi;q=0.9')).json()).toMatchObject({
    code: 'BOOK_UNAVAILABLE',
    message: '"Malgudi Days" अभी उपलब्ध नहीं है',
  })
  expect(await (await borrow('fr')).json()).toMatchObject({
    message: '"Malgudi Days" is not available now',
  })
  await t.stop()
})
// #endregion test
