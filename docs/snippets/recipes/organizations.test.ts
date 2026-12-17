import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './organizations'

// #region test
it('only members work in an organization, and strangers learn nothing', async () => {
  const t = testApp(app)
  const add = (user: string, org: string, body: unknown) =>
    t.request(`/orgs/${org}/shelves`, {
      method: 'POST',
      user,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  expect((await add('asha', 'kochi-readers', { name: 'Poetry' })).status).toBe(201)
  // not a member: 404, even with a body that would not validate
  expect((await add('ravi', 'kochi-readers', {})).status).toBe(404)
  expect((await add('ravi', 'no-such-org', { name: 'x' })).status).toBe(404)
  await t.stop()
})
// #endregion test
