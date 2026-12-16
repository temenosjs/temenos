import { afterEach, expect, it, spyOn } from 'bun:test'
import Anthropic from '@anthropic-ai/sdk'
import { testApp } from 'temenos/testing'
import { reachable } from '../../../test/setup'

const { app } = await import('../../app')
const { claude } = await import('../../ai/claude')
const { db } = await import('../../database/db')
const { books } = await import('../../database/schema')

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

// #region test
// no real API call in tests: replace the one method the service uses
const answer = (picks: { bookId: number; reason: string }[]) =>
  spyOn(claude.beta.messages, 'parse').mockResolvedValue({
    stop_reason: 'end_turn',
    parsed_output: { picks },
  } as never)

it.skipIf(!reachable)('suggests books from the catalogue, and only from it', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()
  await t.ready()
  const [book] = await db
    .insert(books)
    .values({ title: 'Swami and Friends', author: 'R. K. Narayan', isbn: '9780226568317' })
    .returning()
  const id = book?.id ?? 0
  const parse = answer([
    { bookId: id, reason: 'Boyhood mischief in a small South Indian town.' },
    { bookId: 9999, reason: 'A book the library does not have.' }, // dropped
  ])

  const res = await t.as('asha').suggestions.post({ wish: 'something funny set in a small town' })
  expect(res.data).toEqual([
    {
      bookId: id,
      title: 'Swami and Friends',
      author: 'R. K. Narayan',
      reason: 'Boyhood mischief in a small South Indian town.',
    },
  ])
  // the catalogue went in the system prompt, the wish as the member's message
  const [request] = parse.mock.calls[0] ?? []
  expect(JSON.stringify(request?.system)).toContain(`${id}: Swami and Friends, by R. K. Narayan`)
  expect(request?.messages).toEqual([
    { role: 'user', content: 'something funny set in a small town' },
  ])
  parse.mockRestore()
})

it.skipIf(!reachable)('an API failure is a 503 the client can handle', async () => {
  const t = testApp(app, { database: 'rollback' })
  stop = () => t.stop()
  const parse = spyOn(claude.beta.messages, 'parse').mockRejectedValue(
    new Anthropic.APIConnectionError({ message: 'connection reset' }),
  )
  const res = await t.as('asha').suggestions.post({ wish: 'a long sea voyage' })
  expect(res.status).toBe(503)
  expect(res.error?.value).toMatchObject({ code: 'SUGGESTIONS_UNAVAILABLE' })
  parse.mockRestore()
})
// #endregion test

it.skipIf(!reachable)(
  'a refusal is a 503 too, and the route is rate limited per member',
  async () => {
    const t = testApp(app, { database: 'rollback' })
    stop = () => t.stop()
    const parse = spyOn(claude.beta.messages, 'parse').mockResolvedValue({
      stop_reason: 'refusal',
      parsed_output: null,
    } as never)
    const ask = () => t.as('ravi').suggestions.post({ wish: 'anything at all' })
    expect((await ask()).status).toBe(503)
    for (let i = 0; i < 9; i++) await ask()
    expect((await ask()).status).toBe(429)
    expect((await t.client.suggestions.post({ wish: 'no login' })).status).toBe(401)
    parse.mockRestore()
  },
)
