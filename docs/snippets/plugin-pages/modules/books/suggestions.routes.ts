import { ai, routes, t } from 'temenos'

const books = new Map([
  ['b1', 'Dune by Frank Herbert'],
  ['b2', 'Emma by Jane Austen'],
])
const catalogue = [...books].map(([id, title]) => `${id}: ${title}`).join('\n')

// #region routes
// src/modules/books/suggestions.routes.ts
const Picks = t.Object({
  picks: t.Array(t.Object({ bookId: t.String(), reason: t.String() }), { maxItems: 3 }),
})

export const suggestionRoutes = routes('/suggestions')
  .post(
    '/',
    async ({ body }) => {
      const { output } = await ai.generate({
        system: `Pick up to three books from this list for the member.\n${catalogue}`,
        prompt: body.wish,
        schema: Picks, // the answer has this shape, and TypeScript knows it
        effort: 'low',
      })
      return { picks: output.picks.filter((p) => books.has(p.bookId)) }
    },
    {
      body: t.Object({ wish: t.String({ maxLength: 500 }) }),
      rateLimit: { max: 10, per: '1h', by: 'user' }, // each call costs money
    },
  )
  // the answer, sent piece by piece as the model writes it
  .post(
    '/summary',
    async function* ({ body }) {
      yield* ai.stream({ system: 'Summarise for a library member.', prompt: body.text })
    },
    {
      body: t.Object({ text: t.String({ maxLength: 20_000 }) }),
      rateLimit: { max: 10, per: '1h', by: 'user' },
    },
  )
// #endregion routes
