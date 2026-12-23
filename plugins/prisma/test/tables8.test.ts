// The tables the docs tell a Prisma 8 app to add, made by Prisma from the schema in the docs: the
// contract next to it is up to date, and the outbox, the files table and the audit log work on them.
import { describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { audit, createApp, emit, event, on, runWithContext, t, transaction } from 'temenos'
import { auditStoreContract } from 'temenos/testing/contracts'
import { prisma8 } from '../../../packages/temenos/test/helpers/prisma8'
import { prisma } from '../src'
import { prisma8Raw } from '../src/client'
import { auditStore, filesStore } from '../src/stores'
import { client, db, pool, reachable } from './fixtures/tables8'

it.each([
  ['plugins/prisma/test/fixtures/prisma8', 'generated'],
  ['plugins/better-auth/test/fixtures/prisma8', 'generated'],
  ['docs/snippets/better-auth-prisma', 'src/database/generated'],
])(
  'the contract is up to date with the schema: %s',
  async (folder, generated) => {
    const of = join(import.meta.dir, '../../..', folder)
    const output = await mkdtemp(join(tmpdir(), 'temenos-contract-'))
    await prisma8(of, ['contract', 'emit'], { PRISMA8_TEST_OUTPUT: output })
    for (const file of ['contract.json', 'contract.d.ts']) {
      expect(await Bun.file(join(output, file)).text()).toBe(
        await Bun.file(join(of, generated, file)).text(),
      )
    }
    await rm(output, { recursive: true })
  },
  60_000,
)

describe.skipIf(!reachable)('the tables of the docs on Prisma 8', () => {
  const raw = prisma8Raw(client)
  const Opened = event('loan.opened', t.Object({ loanId: t.Number() }))
  const heard: number[] = []
  const app = createApp()
    .use(prisma(db, { pool, outbox: 'outbox_events', files: 'files', audit: 'audit_log' }))
    .use(on(Opened, ({ loanId }) => void heard.push(loanId)))
  const books = () => db.orm.public.Book

  it('saves an event with the change and delivers it', async () => {
    await runWithContext(app, () =>
      transaction(async () => {
        const loan = await db.orm.public.BookLoan.create({ memberId: 'ann', bookId: 1 })
        await emit(Opened, { loanId: loan.id })
      }),
    )
    for (let i = 0; i < 50 && heard.length === 0; i++) await Bun.sleep(20)
    expect(heard).toHaveLength(1)
    const [event] = await db.orm.public.OutboxEvent.all()
    expect(event).toMatchObject({ name: 'loan.opened', payload: { loanId: heard[0] } })
  })

  it('keeps a row for every file', async () => {
    const files = filesStore(raw, 'files')
    const file = { key: 'covers/a.png', size: 12, contentType: 'image/png', private: true }
    await files.record({ ...file, pii: false, ownerType: null, ownerId: null } as never)
    const later = { olderThan: new Date(Date.now() + 1000), limit: 10 }
    expect(await files.pending(later)).toEqual([file.key])
    await files.confirm([file.key])
    expect(await files.pending(later)).toEqual([])
  })

  auditStoreContract('prisma 8', () => ({
    store: auditStore(raw, 'audit_log'),
    transaction: async (fn, rollback) => {
      const undo = new Error('undo')
      await client
        .transaction(async (tx) => {
          await fn(tx)
          if (rollback) throw undo
        })
        .catch((error) => {
          if (error !== undo) throw error
        })
    },
  }))

  it('an entry is kept with its change, and goes when the change is rolled back', async () => {
    const { id } = await books().create({ title: 'Emma', isbn: 'tables-1' })
    const rename = (title: string) =>
      // #region audit
      transaction(async () => {
        const before = await db.orm.public.Book.where({ id }).forUpdate().firstOrThrow()
        const after = await db.orm.public.Book.where({ id }).updateFirst({ title })
        await audit.record('book.renamed', { target: { type: 'book', id }, before, after })
        // #endregion audit
        if (title === 'fails') throw new Error('rolled back')
      })
    await runWithContext(app, { user: { id: 'lib-1' }, tenantId: 'acme' }, async () => {
      await rename('Emma, 2nd edition')
      await expect(rename('fails')).rejects.toThrow('rolled back')
      const { data } = await audit.list({ target: { type: 'book', id } })
      expect(data).toHaveLength(1)
      expect(data[0]).toMatchObject({
        actorId: 'lib-1',
        changes: { title: { from: 'Emma', to: 'Emma, 2nd edition' } },
      })
    })
  })
})
