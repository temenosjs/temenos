import { describe, expect, it } from 'bun:test'
import { createApp, routes } from '../src'

// Elysia makes the outer request handler `async` when any `onRequest` hook looks async to it (it
// reads the hook's source). Every request then pays for a promise. This guards the hooks Temenos adds.
describe('the request path Temenos builds stays synchronous where it can', () => {
  it('no onRequest hook of a plain createApp() is treated as async', async () => {
    const app = createApp({ logger: { level: 'info' }, docs: { enabled: false } }).use(
      routes('', { public: true }).get('/x', () => 'ok', { public: true }),
    )
    expect((await app.handle(new Request('http://localhost/x'))).status).toBe(200)
    const hooks = (app as unknown as { event: { request: { isAsync?: boolean }[] } }).event.request
    expect(hooks.length).toBeGreaterThan(0)
    expect(hooks.map((h) => h.isAsync)).toEqual(hooks.map(() => false))
  })
})
