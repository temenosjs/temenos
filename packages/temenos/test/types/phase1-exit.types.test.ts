import { expect, it } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { buildApp } from '../fixtures/library/app'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type IsAny<T> = 0 extends 1 & T ? true : false

const client = treaty(buildApp())

it('the Eden client of the fixture app is fully typed', async () => {
  const res = await client.loans.post({ bookId: 'book-2' })
  if (res.error) {
    // failure: the declared error codes, exact
    if (res.error.status === 409) {
      const code: 'ALREADY_BORROWED' | 'LIMIT_REACHED' = res.error.value.code
      const exact: Eq<typeof res.error.value.code, 'ALREADY_BORROWED' | 'LIMIT_REACHED'> = true
      const notAny: IsAny<typeof res.error.value> = false
      expect([code, exact, notAny]).toBeDefined()
    }
  } else {
    // success: exactly the declared 201 body
    const body: { id: string; bookId: string } = res.data
    expect(body).toBeDefined()
  }
  // the body and the path are checked
  // @ts-expect-error bookId must be a string
  await client.loans.post({ bookId: 1 })
})

it('plugin routes are part of the client', () => {
  expect(typeof client['sms-outbox']?.get).toBe('function')
  const list = client.loans.get
  expect(typeof list).toBe('function')
})
