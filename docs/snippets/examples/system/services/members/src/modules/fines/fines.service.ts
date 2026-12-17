// services/members/src/modules/fines/fines.service.ts
import { ChargeLateFine } from '@library/contracts'
import { and, eq, isNull, sum } from 'drizzle-orm'
import { handle } from 'temenos'
import { db } from '../../database/db'
import { FineError, fines } from './fines.schema'

// #region service
export const fineService = {
  // safe to run twice: the loan id is unique, so the second insert does nothing
  charge(input: { memberId: string; loanId: string; amount: number }) {
    return db.insert(fines).values(input).onConflictDoNothing()
  },

  async unpaidTotal(memberId: string) {
    const [row] = await db
      .select({ total: sum(fines.amount) })
      .from(fines)
      .where(and(eq(fines.memberId, memberId), isNull(fines.paidAt)))
    return Number(row?.total ?? 0)
  },

  listFor(memberId: string) {
    return db.select().from(fines).where(eq(fines.memberId, memberId))
  },

  async pay(memberId: string, id: string) {
    const [fine] = await db
      .update(fines)
      .set({ paidAt: new Date() })
      .where(and(eq(fines.id, id), eq(fines.memberId, memberId)))
      .returning()
    if (!fine) throw FineError.NOT_FOUND()
    return fine
  },
}

// the loans service sends ChargeLateFine when a book comes back late; members owns it
export const chargeLateFine = handle(ChargeLateFine, async function chargeLateFine(fine) {
  await fineService.charge(fine)
})
// #endregion service
