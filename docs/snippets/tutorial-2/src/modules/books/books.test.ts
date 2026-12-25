import { afterEach, expect, test } from 'bun:test'
import { testApp } from 'temenos/testing'
import { reachable } from '../../../test/setup'

// after the setup above has set the environment the app reads
const { app } = await import('../../app')
// the page shows plain `it`; here the tests need a Postgres
const it = test.skipIf(!reachable)

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

// #region test
// src/modules/books/books.test.ts: against Postgres, and each test is rolled back
const admin = { id: '1', role: 'admin' } as const

it('a book is borrowed once, with its own error code', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()

  const added = await t.as(admin).books.post({ title: 'Malgudi Days', author: 'R. K. Narayan' })
  expect(added.status).toBe(201)
  const id = added.data?.id ?? 0

  expect((await t.as('2').books({ id }).borrow.post()).data).toMatchObject({ available: false })

  const again = await t.as('3').books({ id }).borrow.post()
  expect(again.status).toBe(409)
  expect(again.error?.value).toMatchObject({ code: 'ALREADY_ON_LOAN' })

  expect((await t.as('3').books({ id: 999 }).borrow.post()).status).toBe(404)
})
// #endregion test
