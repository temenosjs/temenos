import { describe, expect, it } from 'bun:test'
import { Auth, createApp, currentUser, definePlugin, routes } from '../src'

const quiet = { logger: { level: 'silent' } } as const
const call = async (
  app: { handle: (r: Request) => Promise<Response> },
  path: string,
  user?: string,
) => app.handle(new Request(`http://localhost${path}`, { headers: user ? { 'x-user': user } : {} }))

/** An auth provider of the kind a plugin registers. */
const authPlugin = (provider: Partial<Parameters<typeof makeAuth>[0]> = {}) => makeAuth(provider)

function makeAuth(options: {
  users?: Record<string, Record<string, unknown>>
  roles?: (user: never) => readonly string[]
}) {
  const users = options.users ?? {}
  return definePlugin({
    name: 'fake-auth',
    provides: Auth,
    setup: ({ provide }) =>
      provide(Auth, {
        getSession: (request) => {
          const id = request.headers.get('x-user')
          const found = id ? users[id] : undefined
          return found ? { user: found as never, session: { id: `s-${id}`, fresh: true } } : null
        },
        ...(options.roles && { roles: options.roles }),
      }),
  })()
}

describe('the Auth contract', () => {
  it('a session logs the user in, and `session` may ride along', async () => {
    const app = createApp(quiet)
      .use(authPlugin({ users: { 'u-1': { id: 'u-1', name: 'Ann' } } }))
      .use(routes('/me').get('/', ({ user }) => ({ id: user.id })))
    expect((await call(app, '/me/', 'u-1')).status).toBe(200)
    expect((await call(app, '/me/')).status).toBe(401)
  })

  it('without a provider every non-public route is 401', async () => {
    const app = createApp(quiet).use(routes('/me').get('/', ({ user }) => user.id))
    expect((await call(app, '/me/', 'u-1')).status).toBe(401)
  })

  describe('roles', () => {
    const guarded = (plugin: ReturnType<typeof authPlugin>) =>
      createApp(quiet)
        .use(plugin)
        .use(routes('/admin').get('/', () => 'ok', { role: 'admin' as never }))

    it("defaults to the user's own `role` field", async () => {
      const app = guarded(
        authPlugin({
          users: { boss: { id: 'boss', role: 'admin' }, ann: { id: 'ann', role: 'member' } },
        }),
      )
      expect((await call(app, '/admin/', 'boss')).status).toBe(200)
      expect((await call(app, '/admin/', 'ann')).status).toBe(403)
    })

    it("defaults to the user's own `roles` list", async () => {
      const app = guarded(
        authPlugin({ users: { boss: { id: 'boss', roles: ['admin', 'member'] } } }),
      )
      expect((await call(app, '/admin/', 'boss')).status).toBe(200)
    })

    it("the provider's roles() wins when it has one", async () => {
      // the user carries no role at all: only the provider knows
      const app = guarded(
        authPlugin({
          users: { boss: { id: 'boss' }, ann: { id: 'ann' } },
          roles: (user) => ((user as { id: string }).id === 'boss' ? ['admin'] : ['member']),
        }),
      )
      expect((await call(app, '/admin/', 'boss')).status).toBe(200)
      expect((await call(app, '/admin/', 'ann')).status).toBe(403)
    })
  })

  it('currentUser() is the logged-in user inside a request', async () => {
    const app = createApp(quiet)
      .use(authPlugin({ users: { 'u-1': { id: 'u-1' } } }))
      .use(routes('/who', { public: true }).get('/', () => ({ id: currentUser()?.id ?? null })))
    expect(await (await call(app, '/who/', 'u-1')).json()).toEqual({ id: 'u-1' })
    expect(await (await call(app, '/who/')).json()).toEqual({ id: null })
  })
})
