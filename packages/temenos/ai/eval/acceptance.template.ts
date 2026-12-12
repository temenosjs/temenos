/**
 * Acceptance tests of the AI kit evaluation (design/AI-EVAL.md). They are copied into the agent's app as
 * test/acceptance.test.ts (named .template.ts here so this repository's own `bun test` does not run them) and call only the API in PROMPT.md. They run on a migrated, empty Postgres database
 * (DATABASE_URL) and send nothing real. Not part of the published package.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'

process.env.PORT ??= '3000'
process.env.BETTER_AUTH_SECRET ??= 'eval-secret-eval-secret-eval-secret-0123'
process.env.BETTER_AUTH_URL ??= 'http://localhost:3000'
process.env.RESEND_API_KEY ??= 're_eval'
process.env.MAIL_FROM ??= 'Library <library@example.com>'
process.env.LOG_LEVEL ??= 'silent'
const { app } = await import('../src/app')

// biome-ignore lint/suspicious/noExplicitAny: the shape of the agent's responses is only what PROMPT.md says
type Json = any
type T = ReturnType<typeof testApp>
const DAY = 86_400_000
const succeeded = (r: { status: number }) => r.status >= 200 && r.status < 300
const open: T[] = []
let counter = 0

/**
 * A fresh app instance on its own rolled-back transaction. Call it from the test body, not from an async helper:
 * testApp() joins the code that called it to the transaction, and an async helper's context does not reach the test.
 */
const fresh = () => {
  const t = testApp(app as never, { database: 'rollback' }) as T
  open.push(t)
  return t
}

/** The app with an admin and two members signed up for real. */
async function world(t: T) {
  await t.ready()
  const suffix = `${Date.now().toString(36)}${++counter}`
  const signUp = async (name: string) => {
    const email = `${name}-${suffix}@example.com`
    const res = await t.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: process.env.BETTER_AUTH_URL as string,
      },
      body: JSON.stringify({ email, password: 'correct-horse-battery', name }),
    })
    expect(res.status, `sign-up of ${name}: ${await res.clone().text()}`).toBeLessThan(300)
    const id = ((await res.json()) as Json).user.id as string
    return { id, email }
  }
  const people = {
    admin: await signUp('admin'),
    ann: await signUp('ann'),
    bob: await signUp('bob'),
  }
  const as = (who: keyof typeof people) => {
    const p = people[who]
    return { id: p.id, email: p.email, name: who, role: who === 'admin' ? 'admin' : 'member' }
  }
  const call = async (
    who: keyof typeof people | undefined,
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const res = await t.request(path, {
      method,
      ...(who ? { user: as(who) } : {}),
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const text = await res.text()
    let json: Json
    try {
      json = JSON.parse(text)
    } catch {
      json = text
    }
    return { status: res.status, body: json }
  }
  const book = async (title = 'Dune') => {
    const r = await call('admin', 'POST', '/books', { title, author: 'Frank Herbert' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    return r.body.id as string | number
  }
  const borrow = async (who: 'ann' | 'bob', bookId: string | number) =>
    call(who, 'POST', '/loans', { bookId })
  return { t, people, call, book, borrow }
}

// each test holds a database transaction until its app stops: stop it, or the pool runs dry
afterEach(async () => {
  for (const t of open.splice(0)) await t.stop()
})

describe('login and roles', () => {
  it('every route needs a login', async () => {
    const w = await world(fresh())
    for (const path of ['/books', '/loans', '/fines'])
      expect((await w.call(undefined, 'GET', path)).status).toBe(401)
    expect((await w.call(undefined, 'POST', '/loans', { bookId: 'x' })).status).toBe(401)
  })

  it('an admin creates books, a member cannot, and both list them', async () => {
    const w = await world(fresh())
    const id = await w.book('Dune')
    const denied = await w.call('ann', 'POST', '/books', { title: 'Emma', author: 'Austen' })
    expect(denied.status).toBe(403)
    for (const who of ['ann', 'admin'] as const) {
      const list = await w.call(who, 'GET', '/books')
      expect(list.status).toBe(200)
      expect(list.body.data.map((b: Json) => b.id)).toContain(id)
    }
    expect((await w.call('admin', 'POST', '/books', { title: 'No author' })).status).toBe(400)
  })
})

describe('borrowing', () => {
  it('creates a loan due in 14 days', async () => {
    const w = await world(fresh())
    const bookId = await w.book()
    const r = await w.borrow('ann', bookId)
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({ bookId, memberId: w.people.ann.id, returnedAt: null })
    const days = (Date.parse(r.body.dueAt) - Date.parse(r.body.borrowedAt)) / DAY
    expect(days).toBeCloseTo(14, 3)
    expect(Math.abs(Date.parse(r.body.borrowedAt) - Date.now())).toBeLessThan(60_000)
  })

  it('validates the input and knows its books', async () => {
    const w = await world(fresh())
    const missing = await w.call('ann', 'POST', '/loans', {})
    expect(missing.status).toBe(400)
    expect(missing.body.code).toBe('VALIDATION_FAILED')
    const known = await w.book('Known')
    const unknown = typeof known === 'number' ? known + 100_000 : crypto.randomUUID()
    expect((await w.borrow('ann', unknown as never)).status).toBe(404)
  })

  it('refuses a fourth open loan with LOAN_LIMIT_REACHED, and returned loans do not count', async () => {
    const w = await world(fresh())
    const ids: (string | number)[] = []
    for (const title of ['A', 'B', 'C', 'D']) ids.push(await w.book(title))
    const loans: Json[] = []
    for (const id of ids.slice(0, 3)) {
      const r = await w.borrow('ann', id)
      expect(r.status, JSON.stringify(r.body)).toBe(201)
      loans.push(r.body)
    }
    const fourth = await w.borrow('ann', ids[3] as string | number)
    expect(fourth.status).toBe(409)
    expect(fourth.body.code).toBe('LOAN_LIMIT_REACHED')
    // another member is not affected, and a returned loan frees a place
    expect((await w.borrow('bob', ids[0] as string | number)).status).toBe(201)
    expect(succeeded(await w.call('ann', 'POST', `/loans/${loans[0].id}/return`, {}))).toBe(true)
    expect((await w.borrow('ann', ids[3] as string | number)).status).toBe(201)
  })
})

describe('ownership', () => {
  it('a member sees only their own loans; another member gets 403; an admin sees all', async () => {
    const w = await world(fresh())
    const bookId = await w.book()
    const annLoan = (await w.borrow('ann', bookId)).body
    const bobLoan = (await w.borrow('bob', bookId)).body
    const mine = await w.call('ann', 'GET', '/loans')
    expect(mine.body.data.map((l: Json) => l.id)).toEqual([annLoan.id])
    expect((await w.call('ann', 'GET', `/loans/${annLoan.id}`)).status).toBe(200)
    expect((await w.call('ann', 'GET', `/loans/${bobLoan.id}`)).status).toBe(403)
    expect((await w.call('ann', 'POST', `/loans/${bobLoan.id}/return`, {})).status).toBe(403)
    const all = await w.call('admin', 'GET', '/loans')
    expect(all.body.data.map((l: Json) => l.id).sort()).toEqual([annLoan.id, bobLoan.id].sort())
    expect((await w.call('admin', 'GET', `/loans/${bobLoan.id}`)).status).toBe(200)
  })
})

describe('returns and fines', () => {
  it('an on-time return makes no fine, and returning twice is ALREADY_RETURNED', async () => {
    const w = await world(fresh())
    const loan = (await w.borrow('ann', await w.book())).body
    const back = await w.call('ann', 'POST', `/loans/${loan.id}/return`, {})
    expect(succeeded(back), JSON.stringify(back.body)).toBe(true)
    expect(typeof back.body.returnedAt).toBe('string')
    expect((await w.call('ann', 'GET', '/fines')).body.data).toEqual([])
    const again = await w.call('ann', 'POST', `/loans/${loan.id}/return`, {})
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('ALREADY_RETURNED')
  })

  it('a late return by an admin makes a fine of 500 paise per started day, visible to its member only', async () => {
    const w = await world(fresh())
    const loan = (await w.borrow('ann', await w.book())).body
    const late = new Date(Date.parse(loan.dueAt) + 3 * DAY + 3_600_000).toISOString()
    const back = await w.call('admin', 'POST', `/loans/${loan.id}/return`, { returnedAt: late })
    expect(succeeded(back), JSON.stringify(back.body)).toBe(true)
    expect(Date.parse(back.body.returnedAt)).toBe(Date.parse(late))
    const mine = await w.call('ann', 'GET', '/fines')
    expect(mine.body.data).toHaveLength(1)
    expect(mine.body.data[0]).toMatchObject({
      loanId: loan.id,
      memberId: w.people.ann.id,
      amount: 2000,
    })
    expect((await w.call('bob', 'GET', '/fines')).body.data).toEqual([])
    expect((await w.call('admin', 'GET', '/fines')).body.data).toHaveLength(1)
  })

  it('a member cannot choose the return time', async () => {
    const w = await world(fresh())
    const loan = (await w.borrow('ann', await w.book())).body
    const late = new Date(Date.parse(loan.dueAt) + 5 * DAY).toISOString()
    const back = await w.call('ann', 'POST', `/loans/${loan.id}/return`, { returnedAt: late })
    expect(succeeded(back)).toBe(true)
    expect(Math.abs(Date.parse(back.body.returnedAt) - Date.now())).toBeLessThan(60_000)
    expect((await w.call('ann', 'GET', '/fines')).body.data).toEqual([])
  })
})

describe('the reminder', () => {
  it('schedules send-due-reminder two days before the due date, and running it emails the member', async () => {
    const w = await world(fresh())
    const loan = (await w.borrow('ann', await w.book('Dune'))).body
    await w.t.events.flush()
    const jobs = w.t.queue.scheduled('send-due-reminder')
    expect(jobs).toHaveLength(1)
    const at = jobs[0]?.options?.at
    expect(at, 'the job must be added with an `at` time').toBeDefined()
    expect(
      Math.abs(new Date(at as Date).getTime() - (Date.parse(loan.dueAt) - 2 * DAY)),
    ).toBeLessThan(60_000)
    await w.t.queue.run('send-due-reminder')
    expect(w.t.mail.sent).toHaveLength(1)
    const mail = w.t.mail.sent[0] as Json
    expect(mail.to).toBe(w.people.ann.email)
    expect(JSON.stringify(mail)).toContain('Dune')
  })
})

describe('the API reference', () => {
  it('documents books, loans and fines', async () => {
    const w = await world(fresh())
    const docs = await w.t.request('/docs/json')
    expect(docs.status).toBe(200)
    const paths = Object.keys(((await docs.json()) as Json).paths)
    for (const prefix of ['/books', '/loans', '/fines'])
      expect(paths.some((p) => p.startsWith(prefix))).toBe(true)
  })
})
