import { afterAll, beforeAll, expect, it } from 'bun:test'
import { join } from 'node:path'
import { catalogDb, loansDb, reachable, SECRETS } from '../../../../../test/setup'

if (loansDb) process.env.DATABASE_URL = loansDb
const { app } = await import('../../app')
const { testApp } = await import('temenos/testing')

// #region test
// services/loans/src/modules/loans/loans.test.ts
// The catalog runs for real, in its own process with its own database, as in production.
let catalog: ReturnType<typeof Bun.spawn> | undefined
const port = 20_000 + Math.floor(Math.random() * 12_000) // below the ports Linux hands out itself

beforeAll(async () => {
  if (!reachable) return
  catalog = Bun.spawn(['bun', join(import.meta.dir, '../../../../catalog/src/main.ts')], {
    env: { ...process.env, ...SECRETS, DATABASE_URL: catalogDb ?? '', PORT: String(port) },
    stdout: 'ignore',
  })
  process.env.CATALOG_URL = `http://localhost:${port}` // where `service('catalog')` calls
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${process.env.CATALOG_URL}/ready`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break
    await Bun.sleep(100)
  }
})
afterAll(() => catalog?.kill())

const asha = { id: 'asha', role: 'member' } as const
const ravi = { id: 'ravi', role: 'member' } as const

it.skipIf(!reachable)(
  'borrowing asks the catalog, then applies the rules here',
  async () => {
    const t = testApp(app, { database: 'rollback' })

    const loan = await t.as(asha).loans.post({ bookId: 1 })
    expect(loan.status).toBe(201)
    expect(loan.data).toMatchObject({ bookId: 1, title: 'Malgudi Days' })

    // one copy of book 1: Ravi waits. Book 99 is not in the catalogue.
    expect((await t.as(ravi).loans.post({ bookId: 1 })).error?.value).toMatchObject({
      code: 'NO_COPY_LEFT',
    })
    expect((await t.as(ravi).loans.post({ bookId: 99 })).error?.value).toMatchObject({
      code: 'BOOK_NOT_FOUND',
    })

    // the catalog goes down: members get a clear 503, not a crash
    catalog?.kill()
    await catalog?.exited
    const down = await t.as(ravi).loans.post({ bookId: 2 })
    expect(down.status).toBe(503)
    expect(down.error?.value).toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await t.stop()
  },
  30_000,
)
// #endregion test
