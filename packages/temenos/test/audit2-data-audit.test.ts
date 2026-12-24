// audit.list / audit.deleteBefore: only the boolean `true` reads or deletes across tenants.
import { describe, expect, it } from 'bun:test'
import {
  type AuditFilter,
  audit,
  createApp,
  Database,
  definePlugin,
  routes,
  runWithContext,
} from '../src'

function auditDatabase() {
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
          async write() {},
          async list(_tx, filter) {
            filters.push(filter)
            return []
          },
          async deleteBefore(_tx, _date, filter) {
            filters.push(filter)
            return 0
          },
        },
      }),
  })
  return { plugin: plugin(), filters }
}

const silent = { logger: { level: 'silent' as const } }

describe('audit: allTenants', () => {
  it('a query string handed on whole never reads across tenants', async () => {
    const { plugin, filters } = auditDatabase()
    const app = createApp({ ...silent, tenant: () => 'acme' })
      .use(plugin)
      .use(routes('/audit', { public: true }).get('/', ({ query }) => audit.list(query as never)))
    for (const value of ['false', 'true', '1', '0', 'yes', '']) {
      const res = await app.handle(new Request(`http://localhost/audit?allTenants=${value}`))
      expect(res.status).toBe(500)
    }
    expect(filters).toEqual([])
    expect((await app.handle(new Request('http://localhost/audit'))).status).toBe(200)
    expect(filters).toEqual([{ tenantId: 'acme' }])
  })

  it('only the boolean true lists and deletes across tenants; false and undefined keep the tenant', async () => {
    const { plugin, filters } = auditDatabase()
    const app = createApp(silent).use(plugin)
    await runWithContext(app, { tenantId: 'acme' }, async () => {
      for (const value of ['false', 'true', 1, 0, {}, [], null]) {
        await expect(audit.list({ allTenants: value as never })).rejects.toThrow('allTenants')
        await expect(
          audit.deleteBefore(new Date(), { allTenants: value as never }),
        ).rejects.toThrow('allTenants')
      }
      expect(filters).toEqual([])
      await audit.list({ allTenants: false })
      await audit.list({})
      await audit.deleteBefore(new Date(), { allTenants: false })
      await audit.deleteBefore(new Date())
      expect(filters).toEqual(Array(4).fill({ tenantId: 'acme' }))
      filters.length = 0
      await audit.list({ allTenants: true })
      await audit.deleteBefore(new Date(), { allTenants: true })
      expect(filters).toEqual([{}, {}])
    })
  })
})
