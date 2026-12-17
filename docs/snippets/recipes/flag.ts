import { createApp, defineFlag, flags, routes, t } from 'temenos'

// #region flag
// fines.schema.ts: shipped off; FLAG_FINE_WAIVER=10% turns it on for one member in ten
export const fineWaiver = defineFlag('fine-waiver', { default: false })

export const fineRoutes = routes('/fines').get(
  '/mine',
  async () => {
    // the same member gets the same answer every time, so the page does not flicker
    const waiver = await flags.enabled(fineWaiver)
    return { amount: 750, canAskForWaiver: waiver }
  },
  { response: t.Object({ amount: t.Number(), canAskForWaiver: t.Boolean() }) },
)
// #endregion flag

export const app = createApp().use(fineRoutes)
