import { apiKeys, currentApiKey, generateApiKey, hashApiKey } from '@temenosjs/api-keys'
import { createApp, requireTenant, routes, tenantFromPath } from 'temenos'

type Environment = 'live' | 'test'
interface Row {
  id: string
  ownerId: string
  branchId: string
  environment: Environment
  scopes: string[]
}
const rows = new Map<string, Row>() // a table in a real app

export function make(branchId: string, environment: Environment) {
  const { key, hash } = generateApiKey(`sk_${environment}`)
  const scopes = ['loans:read']
  rows.set(hash, { id: `k-${rows.size}`, ownerId: 'svc-1', branchId, environment, scopes })
  return key
}
export { hashApiKey }

// #region tenants
export const app = createApp({ tenant: tenantFromPath('/branches') })
  .use(
    apiKeys<{ environment: 'live' | 'test' }>({
      prefix: ['sk_live', 'sk_test'],
      // `prefix` is the one that matched
      find: async (hash, { prefix }) => {
        const row = rows.get(hash) // a query in a real app
        if (!row || prefix !== `sk_${row.environment}`) return null
        return {
          user: { id: row.ownerId, role: 'member' },
          id: row.id,
          tenant: row.branchId, // this key works for one branch only
          scopes: row.scopes,
          data: { environment: row.environment },
        }
      },
    }),
  )
  .use(
    routes('/branches/:branch/loans').get('/', () => ({
      branch: requireTenant(),
      test: currentApiKey<{ environment: 'live' | 'test' }>()?.data?.environment === 'test',
    })),
  )
// #endregion tenants
