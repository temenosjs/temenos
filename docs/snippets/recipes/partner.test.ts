import { afterEach, expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './partner'

// the partner, answered from here
const original = globalThis.fetch
let up = true
globalThis.fetch = (async () =>
  up
    ? Response.json({ url: 'https://covers.example.com/9780143039655.jpg' })
    : new Response('down', { status: 503 })) as unknown as typeof fetch
afterEach(() => {
  globalThis.fetch = original
})

// #region test
it('when the partner is down, members get the last good cover', async () => {
  const t = testApp(app)
  const cover = () => t.client.books({ isbn: '9780143039655' }).cover.get()
  expect((await cover()).data).toMatchObject({ fresh: true })

  up = false
  expect((await cover()).data).toEqual({
    url: 'https://covers.example.com/9780143039655.jpg',
    fresh: false,
  })
  await t.stop()
})
// #endregion test
