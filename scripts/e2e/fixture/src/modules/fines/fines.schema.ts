import { t } from 'temenos'

export const Fine = t.Object({ id: t.Number(), memberId: t.String(), amount: t.Number() })
export const NewFine = t.Object({
  memberId: t.String({ minLength: 1 }),
  amount: t.Integer({ minimum: 1 }),
})
export const Served = t.Object({ instance: t.String(), at: t.Number() })
