// ADR-158: audit.record / list / deleteBefore against a Database provider that keeps entries in memory.
import { describe, expect, it } from 'bun:test'
import {
  type AuditEntry,
  type AuditFilter,
  audit,
  createApp,
  Database,
  definePlugin,
  routes,
  runWithContext,
  t,
  withTenant,
} from '../src'
import { testApp } from '../src/testing'

function auditDatabase() {
  const entries: AuditEntry[] = []
  const filters: AuditFilter[] = []
  const plugin = definePlugin({
    name: 'memory-db',
    temenos: '^1',
    provides: Database,
    setup: ({ provide }) =>
      provide(Database, {
        client: {},
        transaction: (fn) => fn({}),
        ping: async () => {},
        audit: {
          async write(_tx, rows) {
            entries.push(...rows)
          },
          async list(_tx, filter, limit) {
            filters.push(filter)
            return entries
              .filter((e) => filter.beforeId === undefined || e.id < filter.beforeId)
              .toReversed()
              .slice(0, limit)
          },
          async deleteBefore(_tx, _date, filter) {
            filters.push(filter)
            return 3
          },
        },
      }),
  })
  return { plugin: plugin(), entries, filters }
}

const silent = { logger: { level: 'silent' as const } }

describe('audit.record()', () => {
  it('fills in the user, request id and tenant', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp({ ...silent, tenant: () => 'acme' })
      .use(plugin)
      .use(
        routes('/loans').post('/', async () => {
          await audit.record('loan.exported', {
            target: { type: 'loan', id: 7 },
            meta: { rows: 2 },
          })
        }),
      )
    const test = testApp(app)
    const res = await test.request('/loans', {
      method: 'POST',
      user: 'member-1',
      headers: { 'x-request-id': 'req-9' },
    })
    expect(res.status).toBeLessThan(300)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      action: 'loan.exported',
      actorId: 'member-1',
      apiKeyId: null,
      target: { type: 'loan', id: '7' },
      changes: null,
      meta: { rows: 2 },
      requestId: 'req-9',
      ip: null,
      tenantId: 'acme',
    })
    expect(entries[0]?.createdAt).toBeInstanceOf(Date)
    await test.stop()
  })

  it('records the client address over a real port', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp(silent)
      .use(plugin)
      .use(
        routes('/x', { public: true }).get('/', async () => {
          await audit.record('x.seen')
          return 'ok'
        }),
      )
      .listen(0)
    try {
      await fetch(`http://127.0.0.1:${app.server?.port}/x`)
      expect(entries[0]?.ip).toMatch(/127\.0\.0\.1$/)
      expect(entries[0]?.actorId).toBeNull()
    } finally {
      await app.stop()
    }
  })

  it('stores only what differs, and both shapes of one-sided records', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp(silent).use(plugin)
    const day = new Date('2026-12-01T00:00:00Z')
    await runWithContext(app, async () => {
      await audit.record('a', {
        before: { id: 1, title: 'Emma', due: day, tags: ['x'], pages: 3 },
        after: { id: 1, title: 'Dune', due: new Date(day), tags: ['x', 'y'] },
      })
      await audit.record('b', { after: { id: 1, title: 'Emma', note: null } })
      await audit.record('c', { before: { due: day, cover: new Uint8Array(9), big: 10n } })
    })
    expect(entries.map((e) => e.changes)).toEqual([
      { title: { from: 'Emma', to: 'Dune' }, tags: { from: ['x'], to: ['x', 'y'] } },
      { id: { to: 1 }, title: { to: 'Emma' } },
      { due: { from: day.toISOString() }, cover: { from: '[9 bytes]' }, big: { from: '10' } },
    ] as never)
  })

  it('never stores hidden values: built-in names, schema flags, logger.redact and `hide`', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp({ logger: { level: 'silent', redact: ['nickname'] } })
      .use(plugin)
      .use(
        routes('/members').post('/', () => 'ok', {
          body: t.Object({ email: t.String({ pii: true }) }),
        }),
      )
    await runWithContext(app, () =>
      audit.record('member.updated', {
        before: { password: 'old-1', email: 'a@x.test', nickname: 'Al', pin: '1', name: 'Ann' },
        after: { password: 'new-2', email: 'b@x.test', nickname: 'Bo', pin: null, name: 'Bea' },
        hide: ['pin'],
        meta: { token: 'tok-3', profile: { email: 'b@x.test' }, pin: '4', card: { pin: '5' } },
      }),
    )
    const hidden = { from: '[REDACTED]', to: '[REDACTED]' }
    expect(entries[0]?.changes).toEqual({
      password: hidden,
      email: hidden,
      nickname: hidden,
      pin: { from: '[REDACTED]', to: null },
      name: { from: 'Ann', to: 'Bea' },
    })
    expect(entries[0]?.meta).toEqual({
      token: '[REDACTED]',
      profile: { email: '[REDACTED]' },
      // `hide` covers `meta` too, at any depth (ADR-197)
      pin: '[REDACTED]',
      card: { pin: '[REDACTED]' },
    })
  })

  it('`hide` reaches a hidden name inside a nested value (ADR-197)', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp(silent).use(plugin)
    await runWithContext(app, () =>
      audit.record('member.updated', {
        before: { card: { pin: '1', colour: 'red' } },
        after: { card: { pin: '2', colour: 'red' } },
        hide: ['pin'],
      }),
    )
    expect(JSON.stringify(entries[0]?.changes)).not.toMatch(/"pin":"[12]"/)
    expect(JSON.stringify(entries[0]?.changes)).toContain('red')
  })

  it('names the API key the user came in with', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp(silent).use(plugin)
    const user = Object.defineProperty({ id: 'u-1' }, Symbol.for('temenos.apiKey'), {
      value: { id: 'key-7', prefix: 'lib' },
    })
    await runWithContext(app, { user }, () => audit.record('book.added'))
    expect(entries[0]).toMatchObject({ actorId: 'u-1', apiKeyId: 'key-7' })
  })

  it('takes another actor, who did not come in with the API key of the logged-in user', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp(silent).use(plugin)
    const user = { id: 'lib-1', [Symbol.for('temenos.apiKey')]: { id: 'key-1' } }
    await runWithContext(app, { user }, async () => {
      await audit.record('fine.paid', { actorId: 'member-7' })
      await audit.record('fine.paid', { actorId: null })
      await audit.record('fine.paid', { actorId: 'lib-1' })
    })
    expect(entries.map((e) => [e.actorId, e.apiKeyId])).toEqual([
      ['member-7', null],
      [null, null],
      ['lib-1', 'key-1'],
    ])
  })

  it('stores a value the way it writes itself as JSON', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp(silent).use(plugin)
    class Decimal {
      constructor(private readonly digits: string) {}
      toJSON() {
        return this.digits
      }
    }
    await runWithContext(app, async () => {
      await audit.record('fine.raised', {
        before: { amount: new Decimal('1.50') },
        after: { amount: new Decimal('2.50') },
        meta: { rate: new Decimal('0.1') },
      })
    })
    expect(entries[0]?.changes).toEqual({ amount: { from: '1.50', to: '2.50' } })
    expect(entries[0]?.meta).toEqual({ rate: '0.1' })
  })

  it('writes a list as one entry each, in order, and nothing for an empty list', async () => {
    const { plugin, entries } = auditDatabase()
    const app = createApp(silent).use(plugin)
    await runWithContext(app, async () => {
      await audit.record('book.moved', [
        { target: { type: 'book', id: 1 } },
        { target: { type: 'book', id: 2 } },
      ])
      await audit.record('book.moved', [])
    })
    expect(entries.map((e) => e.target?.id)).toEqual(['1', '2'])
    expect((entries[0]?.id as string) < (entries[1]?.id as string)).toBe(true)
  })

  it('refuses an empty action, and says how to add the table', async () => {
    const { plugin } = auditDatabase()
    await runWithContext(createApp(silent).use(plugin), async () => {
      expect(audit.record(' ')).rejects.toThrow(/needs the action's name/)
    })
    await runWithContext(createApp(silent), async () => {
      expect(audit.record('x')).rejects.toThrow(/auditTable\(\)/)
    })
    expect(audit.record('x')).rejects.toThrow(/outside a request or job/)
  })
})

describe('audit.list() and audit.deleteBefore()', () => {
  it('pages with a cursor until there is no more', async () => {
    const { plugin } = auditDatabase()
    await runWithContext(createApp(silent).use(plugin), async () => {
      await audit.record(
        'x',
        Array.from({ length: 5 }, (_, id) => ({ target: { type: 'n', id } })),
      )
      const seen: (string | undefined)[] = []
      let cursor: string | undefined
      let pages = 0
      do {
        const page = await audit.list({ limit: 2, ...(cursor ? { cursor } : {}) })
        seen.push(...page.data.map((e) => e.target?.id))
        cursor = page.nextCursor ?? undefined
        pages++
      } while (cursor)
      expect(seen).toEqual(['4', '3', '2', '1', '0'])
      expect(pages).toBe(3)
    })
  })

  it("asks for the current tenant's entries only, unless told otherwise", async () => {
    const { plugin, filters } = auditDatabase()
    await runWithContext(createApp(silent).use(plugin), async () => {
      await audit.list()
      await withTenant('acme', () => audit.list({ target: { type: 'loan', id: 4 } }))
      await audit.list({ allTenants: true })
      await withTenant('acme', () => audit.deleteBefore(new Date()))
      expect(await audit.deleteBefore(new Date(), { allTenants: true })).toBe(3)
      expect(audit.deleteBefore(new Date('nope'))).rejects.toThrow(/not a valid Date/)
      // what a database plugin compares as it is must be text, not a query of the caller's own
      for (const query of [
        { actorId: { $ne: null } },
        { action: ['a'] },
        { requestId: 5 },
        { cursor: {} },
        { target: { type: { $gt: '' } } },
      ]) {
        expect(audit.list(query as never)).rejects.toThrow(/must be a string/)
      }
    })
    expect(filters).toEqual([
      { tenantId: null },
      { tenantId: 'acme', targetType: 'loan', targetId: '4' },
      {},
      { tenantId: 'acme' },
      {},
    ])
  })
})
