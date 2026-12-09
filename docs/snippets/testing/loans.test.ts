import { expect, it } from 'bun:test'
import { testApp, testModule } from 'temenos/testing'
import { app, loanRoutes } from './loans'

// #region test
it('borrows a book and sends one email', async () => {
  const t = testApp(app)

  expect((await t.client.loans.get()).status).toBe(401) // nobody logged in

  const res = await t.as('member-1').loans.post({ bookId: 'book-9' }) // typed from the route
  expect(res.status).toBe(201)
  expect(res.data).toEqual({ memberId: 'member-1', bookId: 'book-9' })
  expect(t.mail.sent).toHaveLength(1)
})

it('tests one module on its own', async () => {
  const t = testModule(loanRoutes, { user: { id: 'member-2', role: 'member' } })
  expect((await t.client.loans.get()).data).toEqual({ memberId: 'member-2' })
})
// #endregion test
