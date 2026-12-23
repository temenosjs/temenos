// The audit log on a table a Prisma model maps to (ADR-166).
import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { audit, runWithContext, transaction } from 'temenos'
import { auditStoreContract } from 'temenos/testing/contracts'
import { auditStore } from '../src/stores'
import { app, client, db, raw, reachable, resetTables } from './fixtures/library'

class Rollback extends Error {}
/** Runs `fn` in a transaction, rolled back when asked. */
const rollingBack =
  (open: (fn: (tx: unknown) => Promise<void>) => Promise<unknown>) =>
  async (fn: (tx: unknown) => Promise<void>, rollback: boolean) => {
    try {
      await open(async (tx) => {
        await fn(tx)
        if (rollback) throw new Rollback()
      })
    } catch (error) {
      if (!(error instanceof Rollback)) throw error
    }
  }

afterAll(async () => {
  if (reachable) await client.$disconnect()
})

describe.skipIf(!reachable)('@temenosjs/prisma on Prisma 7: audit log', () => {
  auditStoreContract('prisma', () => ({
    store: auditStore(raw, 'audit_log'),
    transaction: rollingBack((fn) => client.$transaction(fn as never)),
  }))

  describe('in an app', () => {
    beforeEach(resetTables)
    const rename = (id: number, name: string) =>
      transaction(async () => {
        const before = await db.member.findUniqueOrThrow({ where: { id } })
        const after = await db.member.update({ where: { id }, data: { name } })
        await audit.record('member.renamed', { target: { type: 'member', id }, before, after })
        if (name === 'fails') throw new Error('rolled back')
      })

    it('an entry is kept with its change, and goes when the change is rolled back', async () => {
      const { id } = await db.member.create({ data: { email: 'ann@example.com', name: 'Ann' } })
      await runWithContext(app(), { user: { id: 'lib-1' }, tenantId: 'acme' }, async () => {
        await rename(id, 'Anna')
        await expect(rename(id, 'fails')).rejects.toThrow('rolled back')
        const { data } = await audit.list({ target: { type: 'member', id } })
        expect(data).toHaveLength(1)
        expect(data[0]).toMatchObject({
          action: 'member.renamed',
          actorId: 'lib-1',
          tenantId: 'acme',
          changes: { name: { from: 'Ann', to: 'Anna' } },
        })
      })
    })
  })

  it('refuses a name that is not a plain table name', () => {
    expect(() => auditStore(raw, 'audit; drop table members')).toThrow('not a plain table name')
  })
})
