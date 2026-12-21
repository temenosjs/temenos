import { describe, expect, it } from 'bun:test'
import {
  createApp,
  defineChannel,
  definePlugin,
  Realtime,
  realtime,
  routes,
  t,
  tenantFromHeader,
} from '../src'
import { shutdown } from '../src/elysia/shutdown'
import { TemenosConfigError } from '../src/errors/config-error'
import { registryOf } from '../src/plugins/registry'
import { missedSince } from '../src/realtime'
import { testApp } from '../src/testing'

const quiet = { logger: { level: 'silent' as const } }
const loanUpdates = defineChannel(
  'loan-updates',
  t.Object({ loanId: t.String(), status: t.String() }),
)

const app = () =>
  createApp(quiet).use(
    routes('/loans')
      .get('/updates', ({ request }) => realtime.stream(loanUpdates, request, { heartbeat: 1 }))
      .post('/:id/return', async ({ params, query }) => {
        await realtime.publish(
          loanUpdates,
          { loanId: params.id, status: 'returned' },
          query.to ? { to: { userId: query.to } } : {},
        )
        return { ok: true }
      }),
  )

/** Reads a stream's text as it arrives. */
function listen(response: Response) {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let text = ''
  let done = false
  const pump = (async () => {
    for (;;) {
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (chunk.done) {
        done = true
        return
      }
      text += decoder.decode(chunk.value)
    }
  })()
  return {
    get text() {
      return text
    },
    get done() {
      return done
    },
    async until(part: string, ms = 1500) {
      for (let waited = 0; !text.includes(part) && waited < ms; waited += 10) await Bun.sleep(10)
      return text.includes(part)
    },
    cancel: () => reader.cancel(),
    pump,
  }
}

describe('realtime', () => {
  it('opens an event stream, sends a retry hint, then each published message as an SSE event', async () => {
    const t1 = await testApp(app())
    const controller = new AbortController()
    const res = await t1.request('/loans/updates', { user: 'ada', signal: controller.signal })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(res.headers.get('cache-control')).toContain('no-store')
    const live = listen(res)
    expect(await live.until('retry: 3000')).toBe(true)
    await t1.request('/loans/7/return', { method: 'POST', user: 'ada' })
    expect(await live.until('"status":"returned"')).toBe(true)
    expect(live.text).toMatch(
      /id: [\w-]+\nevent: loan-updates\ndata: \{"loanId":"7","status":"returned"\}\n\n/,
    )
    controller.abort()
    await live.pump
    expect(live.done).toBe(true)
  })

  it('a message sent to a user reaches only that user; one without a target reaches everyone', async () => {
    const t1 = await testApp(app())
    const ada = listen(await t1.request('/loans/updates', { user: 'ada' }))
    const bob = listen(await t1.request('/loans/updates', { user: 'bob' }))
    await ada.until('retry')
    await bob.until('retry')
    await t1.request('/loans/1/return?to=ada', { method: 'POST', user: 'ada' })
    await t1.request('/loans/2/return', { method: 'POST', user: 'ada' })
    expect(await ada.until('"loanId":"2"')).toBe(true)
    expect(await bob.until('"loanId":"2"')).toBe(true)
    expect(ada.text).toContain('"loanId":"1"')
    expect(bob.text).not.toContain('"loanId":"1"')
    await ada.cancel()
    await bob.cancel()
  })

  it('a tenant target reaches only the streams of that tenant', async () => {
    const tenanted = createApp({ ...quiet, tenant: tenantFromHeader('x-tenant') }).use(
      routes('/x', { public: true })
        .get('/s', ({ request }) => realtime.stream(loanUpdates, request))
        .post('/send', async ({ query }) => {
          await realtime.publish(
            loanUpdates,
            { loanId: '1', status: 'returned' },
            { to: { tenantId: query.tenant as string } },
          )
          return { ok: true }
        }),
    )
    const t1 = await testApp(tenanted)
    const a = listen(await t1.request('/x/s', { headers: { 'x-tenant': 'north' } }))
    const b = listen(await t1.request('/x/s', { headers: { 'x-tenant': 'south' } }))
    await a.until('retry')
    await b.until('retry')
    await t1.request('/x/send?tenant=north', { method: 'POST', headers: { 'x-tenant': 'north' } })
    expect(await a.until('"loanId":"1"')).toBe(true)
    await Bun.sleep(50)
    expect(b.text).not.toContain('"loanId":"1"')
    await a.cancel()
    await b.cancel()
  })

  describe('inside a tenant (ADR-147)', () => {
    const scoped = () =>
      createApp({ ...quiet, tenant: tenantFromHeader('x-tenant') }).use(
        routes('/x', { public: true })
          .get('/s', ({ request }) => realtime.stream(loanUpdates, request))
          .post('/send', async ({ query }) => {
            const to =
              query.all === '1'
                ? { allTenants: true, ...(query.user && { userId: query.user as string }) }
                : query.user
                  ? { userId: query.user as string }
                  : undefined
            await realtime.publish(
              loanUpdates,
              { loanId: (query.id as string) ?? '1', status: 'returned' },
              to ? { to } : {},
            )
            return { ok: true }
          }),
      )

    it('a publish with no `to` reaches only the current tenant', async () => {
      const t1 = await testApp(scoped())
      const north = listen(await t1.request('/x/s', { headers: { 'x-tenant': 'north' } }))
      const south = listen(await t1.request('/x/s', { headers: { 'x-tenant': 'south' } }))
      const none = listen(await t1.request('/x/s'))
      await north.until('retry')
      await south.until('retry')
      await none.until('retry')
      await t1.request('/x/send?id=n1', { method: 'POST', headers: { 'x-tenant': 'north' } })
      expect(await north.until('"loanId":"n1"')).toBe(true)
      await Bun.sleep(50)
      expect(south.text).not.toContain('n1')
      expect(none.text).not.toContain('n1')
      // with no tenant current, every stream of the channel still gets it
      await t1.request('/x/send?id=all0', { method: 'POST' })
      expect(await north.until('"loanId":"all0"')).toBe(true)
      expect(await south.until('"loanId":"all0"')).toBe(true)
      expect(await none.until('"loanId":"all0"')).toBe(true)
      await north.cancel()
      await south.cancel()
      await none.cancel()
    })

    it('`to: { allTenants: true }` reaches every tenant on purpose', async () => {
      const t1 = await testApp(scoped())
      const north = listen(await t1.request('/x/s', { headers: { 'x-tenant': 'north' } }))
      const south = listen(await t1.request('/x/s', { headers: { 'x-tenant': 'south' } }))
      await north.until('retry')
      await south.until('retry')
      await t1.request('/x/send?id=b1&all=1', { method: 'POST', headers: { 'x-tenant': 'north' } })
      expect(await north.until('"loanId":"b1"')).toBe(true)
      expect(await south.until('"loanId":"b1"')).toBe(true)
      await north.cancel()
      await south.cancel()
    })

    it('a user target stays in the current tenant unless `allTenants` is set', async () => {
      const t1 = await testApp(scoped())
      const adaNorth = listen(
        await t1.request('/x/s', { user: 'ada', headers: { 'x-tenant': 'north' } }),
      )
      const adaSouth = listen(
        await t1.request('/x/s', { user: 'ada', headers: { 'x-tenant': 'south' } }),
      )
      await adaNorth.until('retry')
      await adaSouth.until('retry')
      await t1.request('/x/send?id=u1&user=ada', {
        method: 'POST',
        headers: { 'x-tenant': 'north' },
      })
      expect(await adaNorth.until('"loanId":"u1"')).toBe(true)
      await Bun.sleep(50)
      expect(adaSouth.text).not.toContain('u1')
      await t1.request('/x/send?id=u2&user=ada&all=1', {
        method: 'POST',
        headers: { 'x-tenant': 'north' },
      })
      expect(await adaNorth.until('"loanId":"u2"')).toBe(true)
      expect(await adaSouth.until('"loanId":"u2"')).toBe(true)
      await adaNorth.cancel()
      await adaSouth.cancel()
    })

    it('`allTenants` with a tenant or a room is a config error', async () => {
      const bad = createApp(quiet).use(
        routes('/x', { public: true }).post('/send', async ({ query }) => {
          try {
            await realtime.publish(
              loanUpdates,
              { loanId: '1', status: 'returned' },
              {
                to: query.room
                  ? { allTenants: true, room: 'r' }
                  : { allTenants: true, tenantId: 'a' },
              },
            )
            return { error: null }
          } catch (error) {
            return { error: error instanceof TemenosConfigError ? error.message : String(error) }
          }
        }),
      )
      const t1 = await testApp(bad)
      const a = (await (await t1.request('/x/send', { method: 'POST' })).json()) as {
        error: string
      }
      expect(a.error).toContain('cannot go with `tenantId`')
      const b = (await (await t1.request('/x/send?room=1', { method: 'POST' })).json()) as {
        error: string
      }
      expect(b.error).toContain('a room belongs to one tenant')
    })
  })

  it('sends keep-alive comments on a quiet stream', async () => {
    const t1 = await testApp(app())
    const live = listen(await t1.request('/loans/updates', { user: 'ada' }))
    expect(await live.until(': keep-alive', 2500)).toBe(true)
    await live.cancel()
  })

  it('an installed provider carries the messages, and gets the subscription before the response', async () => {
    const calls: string[] = []
    const handlers: ((m: unknown) => void)[] = []
    const provider = {
      async publish(message: { channel: string }) {
        calls.push(`publish ${message.channel}`)
        for (const h of handlers) h(message)
      },
      subscribe(channel: string, handler: (m: never) => void) {
        calls.push(`subscribe ${channel}`)
        handlers.push(handler as never)
        return () => void calls.push('unsubscribe')
      },
    }
    const plugin = definePlugin({
      name: 'fake-realtime',
      temenos: '^1',
      provides: Realtime,
      setup: ({ provide }) => provide(Realtime, provider as never),
    })()
    const t1 = await testApp(app().use(plugin))
    const live = listen(await t1.request('/loans/updates', { user: 'ada' }))
    expect(calls).toContain('subscribe loan-updates')
    await t1.request('/loans/3/return', { method: 'POST', user: 'ada' })
    expect(await live.until('"loanId":"3"')).toBe(true)
    await live.cancel()
    for (let i = 0; i < 50 && !calls.includes('unsubscribe'); i++) await Bun.sleep(10)
    expect(calls).toContain('unsubscribe')
  })

  it('a client that disconnects is unsubscribed: later messages go nowhere', async () => {
    const t1 = await testApp(app())
    const controller = new AbortController()
    const live = listen(
      await t1.request('/loans/updates', { user: 'ada', signal: controller.signal }),
    )
    await live.until('retry')
    controller.abort()
    await live.pump
    const status = await t1.request('/loans/4/return', { method: 'POST', user: 'ada' })
    expect(status.status).toBeLessThan(300)
    expect(live.text).not.toContain('"loanId":"4"')
  })

  it('a browser that reconnects with Last-Event-ID gets the messages it missed, filtered for it', async () => {
    const t1 = await testApp(app())
    const first = listen(await t1.request('/loans/updates', { user: 'ada' }))
    await first.until('retry')
    await t1.request('/loans/20/return', { method: 'POST', user: 'ada' })
    expect(await first.until('"loanId":"20"')).toBe(true)
    const lastId = /id: (\S+)/.exec(first.text)?.[1] as string
    await first.cancel()
    await t1.request('/loans/21/return', { method: 'POST', user: 'ada' })
    await t1.request('/loans/22/return?to=bob', { method: 'POST', user: 'ada' })
    await t1.request('/loans/23/return?to=ada', { method: 'POST', user: 'ada' })
    const again = listen(
      await t1.request('/loans/updates', { user: 'ada', headers: { 'last-event-id': lastId } }),
    )
    expect(await again.until('"loanId":"23"')).toBe(true)
    const seen = [...again.text.matchAll(/"loanId":"(\d+)"/g)].map((m) => m[1])
    expect(seen).toEqual(['21', '23'])
    expect(again.text).not.toContain('event: resync')
    await again.cancel()
    // an id no longer kept (or never sent) replays nothing, and says the browser should reload
    const stale = listen(
      await t1.request('/loans/updates', { user: 'ada', headers: { 'last-event-id': 'gone' } }),
    )
    await stale.until('retry')
    expect(await stale.until('event: resync')).toBe(true)
    await Bun.sleep(30)
    expect(stale.text).not.toContain('loanId')
    await stale.cancel()
  })

  it('a provider without recent() replays nothing and still streams', async () => {
    const handlers: ((m: unknown) => void)[] = []
    const plugin = definePlugin({
      name: 'plain-realtime',
      temenos: '^1',
      provides: Realtime,
      setup: ({ provide }) =>
        provide(Realtime, {
          async publish(message) {
            for (const h of handlers) h(message)
          },
          subscribe(_channel, handler) {
            handlers.push(handler as never)
            return () => {}
          },
        }),
    })()
    const t1 = await testApp(app().use(plugin))
    const live = listen(
      await t1.request('/loans/updates', { user: 'ada', headers: { 'last-event-id': 'x' } }),
    )
    await live.until('retry')
    await t1.request('/loans/24/return', { method: 'POST', user: 'ada' })
    expect(await live.until('"loanId":"24"')).toBe(true)
    await live.cancel()
  })

  it('a replayed message that also arrives live is sent once (Redis: history read before pub/sub)', async () => {
    // the provider keeps a message in its history before its subscribers hear it, as Redis does
    // when the history read answers before the pub/sub connection delivers
    const handlers: ((m: unknown) => void)[] = []
    const history: { id: string; channel: string; data: unknown }[] = []
    const plugin = definePlugin({
      name: 'late-realtime',
      temenos: '^1',
      provides: Realtime,
      setup: ({ provide }) =>
        provide(Realtime, {
          async publish(message) {
            history.push(message as never)
            setTimeout(() => {
              for (const h of handlers) h(message)
            }, 50)
          },
          subscribe(_channel, handler) {
            handlers.push(handler as never)
            return () => {
              handlers.splice(handlers.indexOf(handler as never), 1)
            }
          },
          recent: async () => history as never,
        }),
    })()
    const t1 = await testApp(app().use(plugin))
    await t1.request('/loans/30/return', { method: 'POST', user: 'ada' })
    await Bun.sleep(80)
    const lastId = history[0]?.id as string
    await t1.request('/loans/31/return', { method: 'POST', user: 'ada' })
    // reconnects before message 31 is delivered live: it comes from the replay, and not again
    const again = listen(
      await t1.request('/loans/updates', { user: 'ada', headers: { 'last-event-id': lastId } }),
    )
    expect(await again.until('"loanId":"31"')).toBe(true)
    await Bun.sleep(120)
    expect([...again.text.matchAll(/"loanId":"31"/g)]).toHaveLength(1)
    await again.cancel()
  })

  it('shutdown ends open streams instead of waiting for the time limit', async () => {
    const open = createApp(quiet)
      .use(
        routes('/s', { public: true }).get('/', ({ request }) =>
          realtime.stream(loanUpdates, request),
        ),
      )
      .listen(0)
    const live = listen(await fetch(`http://localhost:${open.server?.port}/s`))
    await live.until('retry')
    const started = Date.now()
    expect(await shutdown(open, registryOf(open) as never, 5000)).toBe(true)
    expect(Date.now() - started).toBeLessThan(3000)
    await live.pump
    expect(live.done).toBe(true)
  })
})

describe('missedSince: what a reconnecting client missed, and whether that is all (ADR-140)', () => {
  const now = Date.now()
  const id = (msAgo: number) => Bun.randomUUIDv7('hex', now - msAgo)
  const kept = (...ids: string[]) => ids.map((i) => ({ id: i, channel: 'loan-updates', data: i }))
  const [a, b, c] = [id(3000), id(2000), id(1000)]

  it('the last id is kept: what came after it, whole', () => {
    expect(missedSince(kept(a, b, c), a, now)).toEqual({ missed: kept(b, c), gap: false })
    expect(missedSince(kept(a, b, c), c, now)).toEqual({ missed: [], gap: false })
  })
  it('an id of another channel or room: the newer kept messages; whole while kept reaches back past it', () => {
    const other = id(2500)
    expect(missedSince(kept(a, b, c), other, now)).toEqual({ missed: kept(b, c), gap: false })
    // all kept are newer, but the id is recent and fewer than 100 are kept: nothing was dropped
    expect(missedSince(kept(b, c), id(2500), now).gap).toBe(false)
    // nothing kept and the id is recent: nothing was sent since
    expect(missedSince([], id(1000), now)).toEqual({ missed: [], gap: false })
  })
  it('a gap: the id is older than the 5 minute window, 100 newer are kept, it is unknown, or the read failed', () => {
    expect(missedSince([], id(6 * 60_000), now).gap).toBe(true)
    expect(missedSince(kept(b, c), id(6 * 60_000), now)).toEqual({ missed: kept(b, c), gap: true })
    const full = Array.from({ length: 100 }, (_, i) => id(1000 - i)).sort()
    expect(missedSince(kept(...full), id(5000), now).gap).toBe(true)
    expect(missedSince(kept(a, b), 'not-an-id', now)).toEqual({ missed: [], gap: true })
    expect(missedSince(undefined, a, now)).toEqual({ missed: [], gap: true })
  })
})

describe('defineChannel and publish', () => {
  it("refuses the name 'resync': it is the event a reconnecting browser is told to reload with", () => {
    expect(() => defineChannel('resync', t.Object({}))).toThrow(/resync/)
  })

  it('refuses a bad channel name', () => {
    expect(() => defineChannel('Loan Updates', t.Object({}))).toThrow(TemenosConfigError)
  })

  it('publish checks the data against the schema, and needs an app', async () => {
    await expect(realtime.publish(loanUpdates, { loanId: 'x', status: 'y' })).rejects.toThrow(
      TemenosConfigError,
    )
    const t1 = await testApp(
      createApp(quiet).use(
        routes('/p', { public: true }).post('/', async () => {
          try {
            await realtime.publish(loanUpdates, { loanId: 1 } as never)
            return { error: null }
          } catch (error) {
            return { error: (error as Error).message }
          }
        }),
      ),
    )
    const body = (await (await t1.request('/p', { method: 'POST' })).json()) as { error: string }
    expect(body.error).toContain('does not match')
  })
})
