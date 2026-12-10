import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { createApp, transaction } from 'temenos'
import { testApp } from 'temenos/testing'
import { drizzle } from '../src'
import { postgresClassifier } from '../src/classify'
import { TEST_DATABASE_URL } from './fixtures/library'
import { app, client, db, members, resetTables } from './fixtures/members'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('drizzle error tests skipped: run `docker compose up -d postgres`')

afterAll(async () => {
  if (reachable) await client`drop table if exists err_loans, err_fines, err_members`
  await client.close()
})

describe.skipIf(!reachable)('constraint violations on Postgres (library fixture)', () => {
  beforeEach(resetTables)
  const librarian = () => testApp(app).as('lib-1')

  it('a duplicate email: 409 DUPLICATE with the field, never the value', async () => {
    const t = librarian()
    expect((await t.members.post({ email: 'ann@example.com', name: 'Ann' })).status).toBe(201)
    const res = await t.members.post({ email: 'ann@example.com', name: 'Another Ann' })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({
      code: 'DUPLICATE',
      message: 'A record with this email already exists',
      field: 'email',
    })
    const text = JSON.stringify(res.error?.value)
    expect(text).not.toContain('ann@example.com')
    expect(text).not.toContain('err_members_email_key')
  })

  it("a constraint named in the module's errors(): its own code (409 ALREADY_BORROWED)", async () => {
    const t = librarian()
    const member = (await t.members.post({ email: 'ann@example.com', name: 'Ann' })).data as {
      id: number
    }
    expect((await t.loans.post({ memberId: member.id, bookId: 7 })).status).toBe(201)
    const res = await t.loans.post({ memberId: member.id, bookId: 7 })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({
      code: 'ALREADY_BORROWED',
      message: 'This book is already on loan',
    })
  })

  it('a loan for a member that does not exist: 409 REFERENCE_ERROR naming memberId (not member_id)', async () => {
    const res = await librarian().loans.post({ memberId: 999, bookId: 1 })
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({
      code: 'REFERENCE_ERROR',
      message: 'memberId refers to a record that does not exist',
      field: 'memberId',
    })
  })

  it('deleting a member who still has loans: 409 REFERENCE_ERROR', async () => {
    const t = librarian()
    const member = (await t.members.post({ email: 'ann@example.com', name: 'Ann' })).data as {
      id: number
    }
    await t.loans.post({ memberId: member.id, bookId: 3 })
    const res = await t.members({ id: member.id }).delete()
    expect(res.status).toBe(409)
    expect(res.error?.value).toMatchObject({
      code: 'REFERENCE_ERROR',
      message: 'This record is still used by other records',
    })
  })

  it('a missing required column: 400 BAD_REQUEST naming the field', async () => {
    const res = await librarian().members.post({ email: 'bo@example.com' })
    expect(res.status).toBe(400)
    expect(res.error?.value).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'name is required',
      field: 'name',
    })
  })

  it('a check constraint: 400 BAD_REQUEST without the constraint name', async () => {
    const res = await librarian().fines.post({ memberId: 1, amount: -5 })
    expect(res.status).toBe(400)
    expect(res.error?.value).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'A value is not allowed',
    })
    expect(JSON.stringify(res.error?.value)).not.toContain('err_fines_amount_positive')
  })

  it('a violation inside transaction() rolls back and is still mapped', async () => {
    const run = createApp()
      .use(drizzle(db))
      .post('/', () =>
        transaction(async () => {
          await db.insert(members).values({ email: 'cy@example.com', name: 'Cy' })
          await db.insert(members).values({ email: 'cy@example.com', name: 'Cy again' })
        }),
      )
    const res = await run.handle(new Request('http://localhost/', { method: 'POST' }))
    expect(res.status).toBe(409)
    expect(((await res.json()) as { code: string }).code).toBe('DUPLICATE')
    expect(await db.select().from(members)).toEqual([])
  })
})

describe('postgresClassifier', () => {
  const classify = postgresClassifier(() => undefined)

  it('reads the SQLSTATE from `code` too (node-postgres, postgres.js)', () => {
    const error = Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint: 'members_email_key',
      table: 'members',
      detail: 'Key (email)=(ann@example.com) already exists.',
    })
    expect(classify(error)).toEqual({
      kind: 'unique',
      constraint: 'members_email_key',
      fields: ['email'],
    })
  })

  it('reads composite and quoted keys, without the values', () => {
    const error = {
      errno: '23505',
      detail: 'Key (member_id, "bookId")=(1, 7) already exists.',
    }
    expect(classify(error)).toEqual({ kind: 'unique', fields: ['member_id', 'bookId'] })
  })

  it('finds the driver error under Drizzle-style causes', () => {
    const error = { message: 'Failed query', cause: { errno: '23502', column: 'name' } }
    expect(classify(error)).toEqual({ kind: 'not-null', fields: ['name'] })
  })

  it('ignores other errors', () => {
    expect(classify(new Error('connection refused'))).toBeUndefined()
    expect(classify({ code: '42P01' })).toBeUndefined() // undefined table: a bug, stays a 500
    expect(classify({ code: 'ECONNRESET' })).toBeUndefined()
    expect(classify(null)).toBeUndefined()
    expect(classify('text')).toBeUndefined()
  })
})
