import { afterAll, beforeAll, expect, test } from 'bun:test'
import { app } from './app'
import { borrow, title, titleOrNone } from './calls'

const before = process.env.API_URL
beforeAll(() => {
  app.listen(0)
  process.env.API_URL = `http://localhost:${app.server?.port}`
})
afterAll(async () => {
  if (before === undefined) delete process.env.API_URL
  else process.env.API_URL = before
  await app.stop(true)
})

test('unwrap gives data or throws an error that can be asked for its code', async () => {
  expect(await title('1')).toBe('Dune')
  expect(await titleOrNone('9')).toBe('No such book')
})

test('an answer has data or a typed error', async () => {
  expect(await borrow('1')).toBe('This book is on loan')
  expect(await borrow('')).toBe('bookId')
  expect(await borrow('2')).toBe('Borrowed')
})
