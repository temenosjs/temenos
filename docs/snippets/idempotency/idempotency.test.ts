import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app, finesCreated } from './idempotency'

it('the idempotency guide behaves as written: a retry with the same key charges once', async () => {
  const t = testApp(app)
  const body = JSON.stringify({ memberId: 'm1', amount: 5 })
  const send = () =>
    t.request('/fines', {
      user: 'member-1',
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'charge-1' },
      body,
    })
  const first = await send()
  await Bun.sleep(10) // the answer is remembered just after it is sent
  const retry = await send()
  expect(first.status).toBe(201)
  expect(retry.status).toBe(201)
  expect(retry.headers.get('idempotent-replayed')).toBe('true')
  expect(await retry.json()).toEqual(await first.json())
  expect(finesCreated()).toBe(1)
  await t.stop()
})
