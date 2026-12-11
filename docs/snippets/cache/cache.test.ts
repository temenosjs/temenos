import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './cache'

it('the cache guide behaves as written: wrap stores the answer, increment counts', async () => {
  const t = testApp(app)
  const api = t.as('member-1')
  const first = await api.catalog.get()
  expect(first.data).toEqual([{ id: 'b1', title: 'Dune' }])
  expect(await t.cache.get('catalog')).toEqual([{ id: 'b1', title: 'Dune' }])

  const answers: boolean[] = []
  for (let i = 0; i < 4; i++) {
    const res = await api.catalog.borrow.post({ memberId: 'm1' })
    answers.push((res.data as { allowed: boolean }).allowed)
  }
  expect(answers).toEqual([true, true, true, false])
  await t.stop()
})
