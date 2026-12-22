import { defineFlag, flags, routes, t } from 'temenos'

const library = { plan: 'pro', country: 'IN' }

// #region declare
// src/modules/fines/fines.schema.ts
export const newFineRules = defineFlag('new-fine-rules', { default: false })
export const maxLoans = defineFlag('max-loans', { default: 5 })
// #endregion declare

export const fineRoutes = routes('/fines')
  .get('/rules', async () => ({ rules: (await flags.enabled(newFineRules)) ? 'new' : 'old' }), {
    response: t.Object({ rules: t.String() }),
  })
  .get(
    '/limit',
    async () => {
      // #region attributes
      const limit = await flags.value(maxLoans, {
        attributes: { plan: library.plan, country: library.country },
      })
      // #endregion attributes
      return { limit }
    },
    { response: t.Object({ limit: t.Number() }) },
  )
