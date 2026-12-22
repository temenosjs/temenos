import { describe, expect, it } from 'bun:test'
import { Flags } from 'temenos'
import { memoryFlags, testApp } from 'temenos/testing'
import { app as launchdarklyApp } from './launchdarkly'
import { app as posthogApp } from './posthog'

for (const [name, app] of [
  ['posthog', posthogApp],
  ['launchdarkly', launchdarklyApp],
] as const) {
  describe(name, () => {
    it('reads FLAG_ variables while there is no key', async () => {
      process.env.FLAG_NEW_FINE_RULES = 'true'
      const t = testApp(app)
      try {
        expect((await t.as('asha').fines.rules.get()).data).toEqual({ rules: 'new' })
        expect((await t.as('asha').fines.limit.get()).data).toEqual({ limit: 5 })
      } finally {
        delete process.env.FLAG_NEW_FINE_RULES
        await t.stop()
      }
    })

    // #region test
    it('charges by the new rules once the flag is on', async () => {
      const t = testApp(app, { overrides: [[Flags, memoryFlags({ 'new-fine-rules': true })]] })
      expect((await t.as('asha').fines.rules.get()).data).toEqual({ rules: 'new' })
      await t.stop()
    })
    // #endregion test

    it('gives rules the attributes', async () => {
      const byPlan = memoryFlags({ 'max-loans': (c) => (c.attributes?.plan === 'pro' ? 20 : 5) })
      const t = testApp(app, { overrides: [[Flags, byPlan]] })
      expect((await t.as('asha').fines.limit.get()).data).toEqual({ limit: 20 })
      await t.stop()
    })
  })
}
