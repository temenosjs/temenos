import { flags } from 'temenos'
import { newFineRules } from '../flags/fines'

const oldRules = (days: number) => days * 5
const newRules = (days: number) => Math.min(days * 5, 100)

// #region use
// src/modules/fines/fines.service.ts
export const fineService = {
  async calculate(daysLate: number) {
    if (await flags.enabled(newFineRules)) return newRules(daysLate)
    return oldRules(daysLate)
  },
}
// #endregion use
