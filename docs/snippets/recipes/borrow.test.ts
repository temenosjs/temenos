import { beforeEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, reset } from './borrow'

beforeEach(reset)

// #region borrow
it('a retry with the same key borrows once; a different key gets the typed error', async () => {
  const t = testApp(app)
  const send = (key: string) =>
    t.request('/loans', {
      user: 'member-1',
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ bookId: 'b1' }),
    })

  const first = await send('borrow-1')
  await Bun.sleep(10) // the answer is remembered just after it is sent
  const retry = await send('borrow-1')
  expect(first.status).toBe(201)
  expect(retry.status).toBe(201)
  expect(retry.headers.get('idempotent-replayed')).toBe('true')

  const again = await send('borrow-2') // a new attempt, not a retry
  expect(again.status).toBe(409)
  expect(await again.json()).toMatchObject({ code: 'ALREADY_ON_LOAN' })
  await t.stop()
})
// #endregion borrow
