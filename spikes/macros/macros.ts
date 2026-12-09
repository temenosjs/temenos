import { Elysia, t } from 'elysia'

export type User = { id: string; role: 'admin' | 'student' }

/** Stub auth: reads `x-user: id:role` */
function readUser(h: Record<string, string | undefined>): User | null {
  const raw = h['x-user']
  if (!raw) return null
  const [id, role] = raw.split(':')
  return { id: id!, role: role as User['role'] }
}

const hits = new Map<string, number>()

export const macros = new Elysia({ name: 'temenos-macros' })
  // `user` is resolved for every route (null when anonymous)
  .resolve({ as: 'scoped' }, ({ headers }) => ({ user: readUser(headers) }))
  .macro({
    // default: login required. Applied by routes() through guard({ auth: true })
    auth: {
      resolve: ({ user, status }) => {
        if (!user) return status(401, { code: 'UNAUTHORIZED' as const })
        return { user }
      },
    },
    public: {
      // marker only
      detail: { security: [] },
    },
    role: (r: User['role'] | User['role'][]) => ({
      beforeHandle: ({ user, status }) => {
        const roles = Array.isArray(r) ? r : [r]
        if (!user || !roles.includes(user.role)) return status(403, { code: 'FORBIDDEN' as const })
      },
    }),
    errors: (_e: Record<string, [number, string]>) => ({}),
    rateLimit: (o: { max: number; per: number; by?: 'ip' | 'user' }) => ({
      beforeHandle: ({ headers, status }) => {
        const k = headers['x-user'] ?? 'anon'
        const n = (hits.get(k) ?? 0) + 1
        hits.set(k, n)
        if (n > o.max) return status(429, { code: 'RATE_LIMITED' as const })
      },
    }),
  })

export const routes = (prefix: string) => new Elysia({ prefix }).use(macros)

export { t }
