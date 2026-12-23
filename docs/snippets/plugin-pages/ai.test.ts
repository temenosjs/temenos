import { expect, it } from 'bun:test'
import { Ai } from 'temenos'
import { fakeAi, testApp } from 'temenos/testing'
import { load } from './test-env'

const { app: anthropicApp, app } = await load(() => import('./anthropic'))
const { app: openaiApp } = await load(() => import('./openai'))

// #region test
it('suggests books we have', async () => {
  const model = fakeAi({ picks: [{ bookId: 'b1', reason: 'A desert epic' }] }) // the answer
  const t = testApp(app, { overrides: [[Ai, model]] }) // no key, no cost

  const { data } = await t.as('asha').suggestions.post({ wish: 'something with sand' })
  expect(data?.picks[0]?.bookId).toBe('b1')
  expect(model.calls[0]?.messages[0]?.content).toBe('something with sand')
  await t.stop()
})
// #endregion test

it('every AI page behaves as written', async () => {
  for (const each of [anthropicApp, openaiApp]) {
    const unknown = fakeAi({ picks: [{ bookId: 'nope', reason: 'made up' }] })
    const t = testApp(each, { overrides: [[Ai, unknown]] })
    expect((await t.as('asha').suggestions.post({ wish: 'x' })).data).toEqual({ picks: [] })
    unknown.next({ stop: 'refusal' })
    const refused = await t.as('asha').suggestions.post({ wish: 'x' })
    expect(refused.status).toBe(503)
    expect(refused.error?.value).toMatchObject({ code: 'AI_UNAVAILABLE' })
    await t.stop()

    const s = testApp(each, { overrides: [[Ai, fakeAi('A short summary')]] })
    const answer = await s.request('/suggestions/summary', {
      method: 'POST',
      user: 'asha',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'A long book' }),
    })
    expect(await answer.text()).toBe('A short summary')
    await s.stop()
  }
})
