import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { SQL } from 'bun'
import { eq } from 'drizzle-orm'
import { rupees } from 'temenos/schemas'
import { testApp } from 'temenos/testing'
import { notDeleted, softDeleteColumn, updateVersioned } from '../src/columns'
import { app, books, client, db, KEY, librarians, members, resetTables } from './fixtures/columns'
import { TEST_DATABASE_URL } from './fixtures/library'

const reachable = await new SQL(TEST_DATABASE_URL)`select 1`.then(
  () => true,
  () => false,
)
if (!reachable) console.warn('drizzle column tests skipped: run `docker compose up -d postgres`')

afterAll(async () => {
  if (reachable) await client`drop table if exists col_books, col_members, col_librarians`
  await client.close()
})

describe.skipIf(!reachable)('column helpers on Postgres', () => {
  beforeEach(resetTables)

  describe('timestamps()', () => {
    it('sets createdAt and updatedAt on insert', async () => {
      const [book] = await db.insert(books).values({ title: 'Emma' }).returning()
      expect(book?.createdAt).toBeInstanceOf(Date)
      expect(book?.updatedAt).toBeInstanceOf(Date)
    })

    it('moves updatedAt on update and leaves createdAt alone', async () => {
      const [book] = await db.insert(books).values({ title: 'Emma' }).returning()
      await Bun.sleep(5)
      const [changed] = await db
        .update(books)
        .set({ title: 'Emma (2nd ed.)' })
        .where(eq(books.id, book?.id as number))
        .returning()
      expect(changed?.createdAt.getTime()).toBe(book?.createdAt.getTime() as number)
      expect(changed?.updatedAt.getTime()).toBeGreaterThan(book?.updatedAt.getTime() as number)
    })
  })

  describe('softDelete()', () => {
    it('is null while the row is live', async () => {
      const [book] = await db.insert(books).values({ title: 'Walden' }).returning()
      expect(book?.deletedAt).toBeNull()
    })

    it('notDeleted() keeps deleted rows out of a query', async () => {
      await db.insert(books).values([{ title: 'Walden' }, { title: 'Dune' }])
      await db.update(books).set({ deletedAt: new Date() }).where(eq(books.title, 'Dune'))
      const live = await db.select().from(books).where(notDeleted(books))
      expect(live.map((row) => row.title)).toEqual(['Walden'])
      expect(await db.select().from(books)).toHaveLength(2)
    })

    it('softDeleteColumn() finds the column only on tables that use softDelete()', () => {
      expect(softDeleteColumn(books)).toBeDefined()
      expect(softDeleteColumn(members)).toBeUndefined()
      expect(notDeleted(members)).toBeUndefined()
    })
  })

  describe('money()', () => {
    it('stores whole paise and reads back a number', async () => {
      const [book] = await db
        .insert(books)
        .values({ title: 'Ulysses', fine: rupees(12.5) })
        .returning()
      expect(book?.fine).toBe(1250)
      const [stored] = await client`select fine from col_books where id = ${book?.id as number}`
      expect(Number(stored.fine)).toBe(1250)
    })
  })

  describe('encrypted()', () => {
    it('round-trips a value that is ciphertext in the database', async () => {
      const [member] = await db
        .insert(members)
        .values({ name: 'Ann', phone: '+919876543210' })
        .returning()
      expect(member?.phone).toBe('+919876543210')
      const [stored] =
        await client`select phone from col_members where id = ${member?.id as number}`
      expect(stored.phone).not.toContain('9876543210')
      expect(stored.phone.startsWith('v2:')).toBe(true)
    })

    it('encrypts the same value differently every time', async () => {
      await db.insert(members).values([
        { name: 'Ann', phone: '+919876543210' },
        { name: 'Raj', phone: '+919876543210' },
      ])
      const rows = await client`select phone from col_members order by id`
      expect(rows[0].phone).not.toBe(rows[1].phone)
      const read = await db.select().from(members).orderBy(members.id)
      expect(read.map((row) => row.phone)).toEqual(['+919876543210', '+919876543210'])
    })

    it('refuses a value that was changed in the database', async () => {
      const [member] = await db
        .insert(members)
        .values({ name: 'Ann', phone: '+919876543210' })
        .returning()
      const [stored] =
        await client`select phone from col_members where id = ${member?.id as number}`
      const parts = (stored.phone as string).split(':')
      const body = Buffer.from(parts[3] as string, 'base64')
      body[0] = (body[0] as number) ^ 1
      parts[3] = body.toString('base64')
      await client`update col_members set phone = ${parts.join(':')} where id = ${member?.id as number}`
      await expect(Promise.resolve(db.select().from(members))).rejects.toThrow()
    })

    it('refuses a value written without encrypted()', async () => {
      await client`insert into col_members (name, phone) values ('Ann', '+919876543210')`
      await expect(Promise.resolve(db.select().from(members))).rejects.toThrow(/cannot read/)
    })

    it('says what to do when the key is not 32 bytes', async () => {
      process.env.ENCRYPTION_KEY = 'too-short'
      try {
        await expect(
          Promise.resolve(db.insert(members).values({ name: 'Ann', phone: '+919876543210' })),
        ).rejects.toThrow(/32 bytes/)
      } finally {
        process.env.ENCRYPTION_KEY = KEY
      }
    })

    it('keeps rows readable after the key is rotated', async () => {
      await db.insert(members).values({ name: 'Ann', phone: '+919876543210' })
      const next = Buffer.alloc(32, 8).toString('base64')
      process.env.ENCRYPTION_KEY = next
      process.env.ENCRYPTION_KEYS_PREVIOUS = KEY
      try {
        const [read] = await db.select().from(members)
        expect(read?.phone).toBe('+919876543210')
        // a row written now uses the new key, so the old key alone cannot read it
        await db.insert(members).values({ name: 'Raj', phone: '+911111111111' })
        process.env.ENCRYPTION_KEY = KEY
        delete process.env.ENCRYPTION_KEYS_PREVIOUS
        await expect(Promise.resolve(db.select().from(members))).rejects.toThrow(/not configured/)
      } finally {
        process.env.ENCRYPTION_KEY = KEY
        delete process.env.ENCRYPTION_KEYS_PREVIOUS
      }
    })
  })

  describe('audited()', () => {
    it('records who created the row and who changed it', async () => {
      const created = await testApp(app).as('lib-1').books.post({ title: 'Emma' })
      expect(created.status).toBe(201)
      const id = (created.data as { id: number }).id
      expect(created.data).toMatchObject({ createdBy: 'lib-1', updatedBy: 'lib-1' })

      const changed = await testApp(app).as('lib-2').books({ id }).patch({ title: 'Emma (2nd)' })
      expect(changed.data).toMatchObject({ createdBy: 'lib-1', updatedBy: 'lib-2' })
    })

    it('leaves both null when nobody is logged in', async () => {
      const [book] = await db.insert(books).values({ title: 'Beloved' }).returning()
      expect(book?.createdBy).toBeNull()
      expect(book?.updatedBy).toBeNull()
      expect(await db.select().from(librarians)).toHaveLength(2)
    })
  })
  describe('version() and updateVersioned()', () => {
    const t = () => testApp(app).as('lib-1')

    it('starts at 1 and goes up by one on every versioned update', async () => {
      const [book] = await db.insert(books).values({ title: 'Emma' }).returning()
      expect(book?.version).toBe(1)
      const id = book?.id as number

      const once = await t().rename({ id }).patch({ title: 'Emma (2nd)' })
      expect(once.data).toMatchObject({ version: 2, title: 'Emma (2nd)' })
      const twice = await t().rename({ id }).patch({ title: 'Emma (3rd)' })
      expect(twice.data).toMatchObject({ version: 3 })
    })

    it('a write against a version someone already used is 409 STALE_VERSION', async () => {
      const [book] = await db.insert(books).values({ title: 'Dune' }).returning()
      const id = book?.id as number
      const readVersion = book?.version as number

      expect((await t().rename({ id }).patch({ title: 'Dune (reprint)' })).status).toBe(200)

      const late = await t().rename({ id }).patch({ title: 'Dune (other)', version: readVersion })
      expect(late.status).toBe(409)
      expect(late.error?.value).toMatchObject({ code: 'STALE_VERSION' })

      const [row] = await db.select().from(books).where(eq(books.id, id))
      expect(row?.title).toBe('Dune (reprint)')
      expect(row?.version).toBe(2)
    })

    it('two concurrent renames: one wins, the other gets 409', async () => {
      const [book] = await db.insert(books).values({ title: 'Walden' }).returning()
      const id = book?.id as number
      const at = book?.version as number
      const client = testApp(app)
      const [first, second] = await Promise.all([
        client.as('lib-1').rename({ id }).patch({ title: 'Walden A', version: at }),
        client.as('lib-2').rename({ id }).patch({ title: 'Walden B', version: at }),
      ])
      expect([first.status, second.status].sort()).toEqual([200, 409])
      const loser = first.status === 409 ? first : second
      expect(loser.error?.value).toMatchObject({ code: 'STALE_VERSION' })

      const [row] = await db.select().from(books).where(eq(books.id, id))
      expect(row?.version).toBe(2)
    })

    it('a row deleted meanwhile is 409 STALE_VERSION too', async () => {
      const [book] = await db.insert(books).values({ title: 'Beloved' }).returning()
      const id = book?.id as number
      const at = book?.version as number
      await db.delete(books).where(eq(books.id, id))
      const res = await t().rename({ id }).patch({ title: 'Gone', version: at })
      expect(res.status).toBe(409)
      expect(res.error?.value).toMatchObject({ code: 'STALE_VERSION' })
    })

    it('bumps updatedAt and updatedBy with the change', async () => {
      const [book] = await db.insert(books).values({ title: 'Ulysses' }).returning()
      const id = book?.id as number
      await Bun.sleep(5)
      const renamed = await testApp(app)
        .as('lib-2')
        .rename({ id })
        .patch({ title: 'Ulysses (2nd)' })
      // over HTTP the Date is an ISO string (response defaults), though Eden types it as Date
      const row = renamed.data as unknown as { updatedAt: string; updatedBy: string }
      expect(row.updatedBy).toBe('lib-2')
      expect(new Date(row.updatedAt).getTime()).toBeGreaterThan(book?.updatedAt.getTime() as number)
    })

    it('needs an app: called outside a request it says so', async () => {
      await expect(
        updateVersioned(books, { id: 1, version: 1 }, { title: 'Nope' }),
      ).rejects.toThrow(/belongs to no app/)
    })
  })
})
