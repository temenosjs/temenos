import { createApp, type RateLimitRequest, routes, t } from 'temenos'

// #region quotas
// requests a minute for each plan; a tenant's plan would come from your database (cache it)
const perMinute: Record<string, number> = { free: 60, team: 600, enterprise: 6000 }
const planOf = (tenant: string | null) => (tenant?.startsWith('big-') ? 'enterprise' : 'free')

export const app = createApp({
  tenant: (request) => request.headers.get('x-tenant'),
  security: {
    trustProxy: true,
    rateLimit: [
      // every client address: an abuse guard, checked first
      { max: 300, per: '1m' },
      // every tenant: the budget its plan pays for, across all its users and keys
      {
        max: ({ tenant }) => perMinute[planOf(tenant)] ?? 60,
        per: '1m',
        by: 'tenant',
        algorithm: 'sliding',
      },
    ],
  },
}).use(routes('/books', { public: true }).get('/', () => []))
// #endregion quotas

// #region login
/** The account a login is for, from the body; `null` leaves the request out of that limit. */
function account({ body }: RateLimitRequest) {
  const email = (body as { email?: unknown } | undefined)?.email
  return typeof email === 'string' ? email.trim().toLowerCase() : null
}

export const session = routes('/session', { public: true }).post('/', () => ({ ok: true }), {
  body: t.Object({ email: t.String(), password: t.String() }),
  rateLimit: [
    // one address trying many accounts
    { max: 10, per: '1m' },
    // many addresses trying one account
    { max: 5, per: '15m', by: account, algorithm: 'sliding' },
  ],
})
// #endregion login

export const loginApp = createApp({ security: { trustProxy: true } }).use(session)
