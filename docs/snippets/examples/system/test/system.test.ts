import { afterAll, beforeAll, expect, it } from 'bun:test'
import { testSystem } from 'temenos/testing'
import { loadServices, reachable } from './setup'

const { gateway, catalog, members, loans, notifications } = await loadServices()

// #region system
// test/system.test.ts at the root of the system: every service in one process, one in-memory broker
const system = testSystem({
  gateway: gateway.app,
  catalog: catalog.app,
  members: members.app,
  loans: loans.app,
  notifications: notifications.app,
})
// #endregion system
beforeAll(() => reachable && system.ready())
afterAll(() => system.stop())

const admin = { id: '00000000-0000-4000-8000-000000000001', role: 'admin' } as const

/** Signs a member up through the members service; returns them as the gateway would pass them on. */
async function join(name: string, email: string) {
  const { data, status } = await system.members.client.accounts.post({
    name,
    email,
    password: 'correct horse battery',
  })
  expect(status).toBe(201)
  return { id: data?.id ?? '', role: 'member' } as const
}

/** Moves a loan's due date into the past, as if the member kept the book too long. */
async function backdate(loanId: string, days: number) {
  const { db } = await import('../services/loans/src/database/db')
  const { loans: table } = await import('../services/loans/src/database/schema')
  const { eq, sql } = await import('drizzle-orm')
  await db
    .update(table)
    .set({ dueOn: sql`current_date - ${days}::int` })
    .where(eq(table.id, loanId))
}

/** Whether notifications sent a mail with this subject, waiting for its listener's retries. */
async function mailed(subject: string) {
  for (let i = 0; i < 200; i++) {
    await system.settle()
    if (system.notifications.mail.sent.some((m) => m.subject === subject)) return true
    await Bun.sleep(10)
  }
  return false
}

/** Asks the loans service until the borrowing is decided. */
async function decided(as: { id: string; role: 'member' }, id: string) {
  for (let i = 0; i < 200; i++) {
    await system.settle()
    const { data } = await system.loans.as(as).loans.borrowing({ id }).get()
    if (data && data.status !== 'pending') return data
    await Bun.sleep(10)
  }
  throw new Error('the borrowing never finished')
}

it.skipIf(!reachable)(
  'a member joins, borrows a book across three services, returns it late and is fined',
  async () => {
    // #region test
    // 1. a member joins: members emits MemberJoined, notifications keeps the contact
    const asha = await join('Asha', 'asha@example.com')

    // 2. staff add a book with one copy: catalog emits BookAdded, loans copies the title
    const book = await system.catalog
      .as(admin)
      .books.post({ title: 'Malgudi Days', author: 'R. K. Narayan', copies: 1 })
    const bookId = book.data?.id ?? ''
    await system.settle()

    // 3. borrowing runs the saga: members (a call), catalog (a command and its reply), loans
    const started = await system.loans.as(asha).loans.post({ bookId })
    expect(started.status).toBe(202)
    const lent = await decided(asha, started.data?.id ?? '')
    expect(lent.status).toBe('lent')

    // the loan shows the title from loans' own copy; notifications mailed the due date
    const mine = await system.loans.as(asha).loans.get()
    expect(mine.data?.[0]).toMatchObject({ bookId, title: 'Malgudi Days', returnedAt: null })
    expect(await mailed('Your book is ready')).toBe(true)

    // 4. the only copy is out: a second borrower is refused, and nothing is left half done
    const ravi = await join('Ravi', 'ravi@example.com')
    const refused = await system.loans.as(ravi).loans.post({ bookId })
    const answer = await decided(ravi, refused.data?.id ?? '')
    expect(answer).toMatchObject({ status: 'refused', reason: 'Every copy is lent out' })

    // 5. returned 3 days late: loans emits LoanReturned and sends ChargeLateFine to members
    const loanId = lent.loanId ?? ''
    await backdate(loanId, 3) // (test helper: the due date was 3 days ago)
    const back = await system.loans.as(asha).loans({ id: loanId }).return.post()
    expect(back.data).toEqual({ loanId, daysLate: 3 })
    await system.settle()
    const fines = await system.members.as(asha).fines.get()
    expect(fines.data).toMatchObject([{ loanId, amount: 150, paidAt: null }])

    // the copy is back on the shelf, and Asha may not borrow until the fine is paid
    expect((await system.catalog.client.books({ id: bookId }).get()).data?.available).toBe(1)
    const blocked = await system.loans.as(asha).loans.post({ bookId })
    expect(await decided(asha, blocked.data?.id ?? '')).toMatchObject({
      status: 'refused',
      reason: 'Unpaid fines: 150 cents',
    })
    // #endregion test
  },
  30_000,
)

it.skipIf(!reachable)(
  'the members service is down: the borrowing waits and is retried',
  async () => {
    // #region faults
    const meera = await join('Meera', 'meera@example.com')
    const book = await system.catalog
      .as(admin)
      .books.post({ title: 'The Guide', author: 'R. K. Narayan', copies: 2 })

    system.faults.down('members') // calls to members fail, as if it were not running
    const started = await system.loans.as(meera).loans.post({ bookId: book.data?.id ?? '' })
    await system.settle()
    expect(
      (
        await system.loans
          .as(meera)
          .loans.borrowing({ id: started.data?.id ?? '' })
          .get()
      ).data,
    ).toMatchObject({ status: 'pending' }) // the saga retries the step, it does not give up at once

    system.faults.heal('members')
    expect(await decided(meera, started.data?.id ?? '')).toMatchObject({ status: 'lent' })

    // a message delivered twice is handled once: no second fine, no second mail
    const mails = system.notifications.mail.sent.length
    await system.faults.duplicate()
    expect(system.notifications.mail.sent.length).toBe(mails)
    // #endregion faults
  },
  30_000,
)

it.skipIf(!reachable)(
  'the gateway: one address, one login, internal routes closed',
  async () => {
    // #region gateway
    const gw = system.gateway
    const kiran = await join('Kiran', 'kiran@example.com')

    // signing in answers a token, signed with the members service's private key
    const session = await gw.request('/members/accounts/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'kiran@example.com', password: 'correct horse battery' }),
    })
    expect(((await session.json()) as { token: string }).token).toBeString()

    // the gateway checks the login once and passes the user on to every service
    // (in tests, `user` stands for a checked token)
    const me = await gw.request('/members/accounts/me', { user: kiran })
    expect(await me.json()).toMatchObject({ name: 'Kiran' })
    expect((await gw.request('/lending/loans', { user: kiran })).status).toBe(200)
    expect((await gw.request('/lending/loans')).status).toBe(401)

    // routes only services may call are not reachable from outside
    const standing = await gw.request(`/members/internal/members/${kiran.id}/standing`, {
      user: kiran,
    })
    expect(standing.status).toBe(404)
    // #endregion gateway
  },
  30_000,
)
