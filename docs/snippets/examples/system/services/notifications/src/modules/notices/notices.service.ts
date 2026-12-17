// services/notifications/src/modules/notices/notices.service.ts
import { LoanOpened, LoanReturned, MemberJoined } from '@library/contracts'
import { eq } from 'drizzle-orm'
import { mail, on, readModel } from 'temenos'
import { db } from '../../database/db'
import { contacts } from './notices.schema'

// #region listeners
export const contactsCopy = readModel('contacts', { reset: () => db.delete(contacts) }).from(
  MemberJoined,
  async function copyContact({ memberId, name, email }) {
    await db
      .insert(contacts)
      .values({ memberId, name, email })
      .onConflictDoUpdate({ target: contacts.memberId, set: { name, email } })
  },
)

async function contactOf(memberId: string) {
  const [contact] = await db.select().from(contacts).where(eq(contacts.memberId, memberId))
  // MemberJoined comes before any loan, but messages are not ordered: throwing retries later
  if (!contact) throw new Error(`No contact for member ${memberId} yet`)
  return contact
}

export const loanOpenedNotice = on(LoanOpened, async function sendDueDate({ memberId, dueOn }) {
  const { name, email } = await contactOf(memberId)
  await mail.send({
    to: email,
    subject: 'Your book is ready',
    text: `Hello ${name}, enjoy your book. Please bring it back by ${dueOn}.`,
  })
})

export const lateReturnNotice = on(LoanReturned, async function sendLateNotice(loan) {
  if (loan.daysLate === 0) return
  const { name, email } = await contactOf(loan.memberId)
  await mail.send({
    to: email,
    subject: 'A late return',
    text: `Hello ${name}, the book came back ${loan.daysLate} days late, so a fine was added.`,
  })
})
// #endregion listeners
