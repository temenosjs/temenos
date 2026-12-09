import { Elysia } from 'elysia'
import type { User } from './macros'

const readUser = (h: Record<string, string | undefined>): User | null => {
  const raw = h['x-user']
  if (!raw) return null
  const [id, role] = raw.split(':')
  return { id: id!, role: role as User['role'] }
}

/**
 * Typing: `user: User` on every route. `public` narrows `user` to `never` so handlers can't
 * misuse it (they use currentUser() from request context). Runtime: user resolved always.
 * Enforcement: default guard looks up the route's `public` marker lazily.
 */
export const base = new Elysia({ name: 'base5' })
  .resolve({ as: 'scoped' }, ({ headers }) => ({ user: readUser(headers) as User }))
  .macro({
    public: {
      resolve: () => ({ user: undefined as undefined }),
      detail: { security: [] },
    },
  })

export const routes = (prefix: string) => {
  const app = new Elysia({ prefix }).use(base)
  const cache = new Map<string, boolean>()
  return app.onBeforeHandle((ctx) => {
    const key = `${ctx.request.method} ${ctx.route}`
    let isPublic = cache.get(key)
    if (isPublic === undefined) {
      const r = (app as any).routes.find(
        (x: any) => x.method === ctx.request.method && x.path === ctx.route,
      )
      isPublic = r?.hooks?.detail?.security?.length === 0
      cache.set(key, isPublic)
    }
    if (!isPublic && !ctx.user) return ctx.status(401, { code: 'UNAUTHORIZED' as const })
  })
}
