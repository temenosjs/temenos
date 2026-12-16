import { and, eq, isNull, lt, sql } from 'drizzle-orm'
import { cron, NotFoundException, on, PaymentSucceeded, payments, type Static } from 'temenos'
import { env } from '../../config/env'
import { db } from '../../database/db'
import { loans } from '../loans/loans.schema'
import { type Fine, FineError, fines } from './fines.schema'

const FINE = 5_000 // ₹50.00 for a book returned late

function toFine(row: typeof fines.$inferSelect): Static<typeof Fine> {
  return { id: row.id, loanId: row.loanId, amount: row.amount, paid: row.paidAt !== null }
}

export const finesService = {
  // #region charge
  /** Fines every loan that is past its due date and still out. Safe to run twice. */
  async chargeOverdue() {
    const late = await db
      .select({ loanId: loans.id, memberId: loans.memberId })
      .from(loans)
      .where(and(isNull(loans.returnedAt), lt(loans.dueOn, sql`current_date`)))
    if (late.length === 0) return 0
    const added = await db
      .insert(fines)
      .values(late.map((l) => ({ ...l, amount: FINE })))
      .onConflictDoNothing({ target: fines.loanId })
      .returning()
    return added.length
  },
  // #endregion charge

  // #region pay
  /** Starts a payment on the provider's page and returns where to send the member. */
  async pay(memberId: string, fineId: number) {
    const [fine] = await db
      .select()
      .from(fines)
      .where(and(eq(fines.id, fineId), eq(fines.memberId, memberId)))
    if (!fine) throw new NotFoundException(`Fine ${fineId} not found`)
    if (fine.paidAt) throw FineError.ALREADY_PAID()
    const { url } = await payments.checkout({
      amount: fine.amount,
      currency: 'INR',
      reference: `fine-${fine.id}`,
      description: 'Library fine for a late return',
      successUrl: `${env.APP_URL}/fines?paid=${fine.id}`,
      cancelUrl: `${env.APP_URL}/fines`,
    })
    return { url }
  },

  async markPaid(fineId: number) {
    await db
      .update(fines)
      .set({ paidAt: new Date() })
      .where(and(eq(fines.id, fineId), isNull(fines.paidAt)))
  },
  // #endregion pay

  async mine(memberId: string) {
    const rows = await db.select().from(fines).where(eq(fines.memberId, memberId))
    return rows.map(toFine)
  },
}

// #region jobs
// every morning at 06:00 in India, on one server however many you run
export const overdueFines = cron(
  'overdue-fines',
  '0 6 * * *',
  async () => {
    await finesService.chargeOverdue()
  },
  { timezone: 'Asia/Kolkata' },
)

// the provider called the webhook and the plugin checked its signature: the money is in
export const finesListeners = on(PaymentSucceeded, async function markFinePaid({ reference }) {
  if (reference.startsWith('fine-')) await finesService.markPaid(Number(reference.slice(5)))
})
// #endregion jobs
