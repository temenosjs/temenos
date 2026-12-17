import { expect, it } from 'bun:test'
import { Ai } from 'temenos'
import { fakeAi, testApp } from 'temenos/testing'
import { app } from './summary'

// #region test
it('reviews become one line and a mood, and a model failure is a clean 503', async () => {
  const model = fakeAi({ oneLine: 'Warm, funny and short.', mood: 'positive' })
  const t = testApp(app, { overrides: [[Ai, model]] })
  const asha = t.as('asha')

  const ok = await asha.reviews.summary.post({ reviews: ['Loved it', 'Made me laugh'] })
  expect(ok.data).toEqual({ oneLine: 'Warm, funny and short.', mood: 'positive' })
  expect(model.calls[0]?.messages[0]?.content).toContain('Made me laugh')

  model.next(new Error('overloaded'))
  const down = await asha.reviews.summary.post({ reviews: ['Loved it'] })
  expect(down.error?.value).toMatchObject({ code: 'SUMMARY_UNAVAILABLE' })
  await t.stop()
})
// #endregion test
