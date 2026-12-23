import { describe, expect, it } from 'bun:test'
import { FormatRegistry } from 'elysia/type-system'
import { createApp, routes, t } from '../src'

const MEGABYTE = 1_000_000
const long: Record<string, string[]> = {
  uri: [`http://${'a.'.repeat(MEGABYTE / 2)}`, ':'.repeat(MEGABYTE)],
  url: [`http://${'a.'.repeat(MEGABYTE / 2)}`],
  'uri-reference': [`//${'/a'.repeat(MEGABYTE / 2)}`, 'a'.repeat(MEGABYTE)],
  'uri-template': ['{'.repeat(MEGABYTE), 'a'.repeat(MEGABYTE)],
  email: [`a@a.a${'a.'.repeat(MEGABYTE / 2)}`, `a@${'a'.repeat(MEGABYTE)}`],
  'date-time': [`2020-01-01T00:00:00${'0'.repeat(MEGABYTE)}`],
  'json-pointer': ['a'.repeat(MEGABYTE), `/${'~'.repeat(MEGABYTE)}`],
}

describe('string formats on a very long value', () => {
  for (const [format, values] of Object.entries(long)) {
    it(`${format}: answered at once, as not of the format`, () => {
      const check = FormatRegistry.Get(format) as (value: string) => boolean
      for (const value of values) {
        const started = performance.now()
        expect(check(value)).toBe(false)
        // without the length check in front, each of these took 50 to 350 ms
        expect(performance.now() - started).toBeLessThan(20)
      }
    })
  }

  it('ordinary values are judged as before', () => {
    const is = (format: string, value: string) =>
      (FormatRegistry.Get(format) as (value: string) => boolean)(value)
    expect(is('uri', 'https://library.example.com/books?page=2')).toBe(true)
    expect(is('uri', `https://library.example.com/${'a'.repeat(4000)}`)).toBe(true)
    expect(is('uri', 'not a uri')).toBe(false)
    expect(is('email', 'ann@example.com')).toBe(true)
    expect(is('email', 'ann')).toBe(false)
    expect(is('date-time', '2026-01-05T10:00:00.000Z')).toBe(true)
    expect(is('uri-reference', '/books/7')).toBe(true)
    expect(is('uri-template', '/books/{id}')).toBe(true)
  })

  it('a route with a raw format refuses a megabyte of text without holding the process', async () => {
    const app = createApp({ logger: { level: 'silent' } }).use(
      routes('/books', { public: true }).post('/', () => ({ ok: true }), {
        body: t.Object({
          title: t.String(),
          website: t.Optional(t.String({ format: 'uri' })),
          contact: t.Optional(t.String({ format: 'email' })),
        }),
      }),
    )
    const post = (body: unknown) =>
      app.handle(
        new Request('http://localhost/books', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
    expect((await post({ title: 'Dune', website: 'https://example.com' })).status).toBe(201)
    await post({ title: 'Dune', website: 'x' }) // warm up the error path
    const body = { title: 'Dune', website: `http://${'a.'.repeat(499_000)}` }
    const started = performance.now()
    const answer = await post(body)
    const took = performance.now() - started
    expect(answer.status).toBe(400)
    // it took 500 to 900 ms before
    expect(took).toBeLessThan(150)
    expect((await post({ title: 'Dune', contact: `a@a.a${'a.'.repeat(400_000)}` })).status).toBe(
      400,
    )
  })
})
