import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './loans'

it('checks login, role and ownership, in that order', async () => {
  const t = testApp(app)
  expect((await t.client.loans({ id: 1 }).get()).status).toBe(401) // nobody logged in

  const member = t.as('member-1')
  expect((await member.loans({ id: 1 }).get()).status).toBe(200) // their own
  expect((await member.loans({ id: 2 }).get()).status).toBe(403) // someone else's
  expect((await member.loans({ id: 9 }).get()).status).toBe(404)
  expect((await member.loans.get()).status).toBe(403) // role needed

  const admin = t.as({ id: 'boss', role: 'admin' })
  expect((await admin.loans({ id: 2 }).get()).status).toBe(200)
  expect((await admin.loans.get()).data).toHaveLength(2)
})
