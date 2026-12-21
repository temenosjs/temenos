import { createApp, routes, t } from 'temenos'

// #region always
export const app = createApp({
  tenant: (request) => request.headers.get('x-tenant'),
  security: {
    trustProxy: true,
    rateLimit: [
      { max: 300, per: '1m' },
      // the tenant's quota counts on every route, its own budget or not
      { max: 1000, per: '1m', by: 'tenant', algorithm: 'sliding', always: true },
    ],
  },
})
// #endregion always

// #region concurrent
const reports = routes('/reports', { public: true }).get('/', () => buildReport(), {
  rateLimit: [
    { max: 30, per: '1m', by: 'tenant' },
    // and no more than 2 reports running at once for one tenant
    { concurrent: 2, by: 'tenant' },
  ],
})
// #endregion concurrent

// #region cost
const loans = routes('/loans', { public: true }).get('/export', () => 'csv', {
  query: t.Object({ all: t.Optional(t.String()) }),
  rateLimit: {
    max: 100,
    per: '1h',
    by: 'tenant',
    // an export of every row uses 20 units, a page uses 1
    cost: ({ request }) => (new URL(request.url).searchParams.has('all') ? 20 : 1),
  },
})
// #endregion cost

/** Stands in for slow work: a report finishes when the test opens its gate. */
export const gates: (() => void)[] = []
function buildReport() {
  return new Promise<string>((done) => gates.push(() => done('report')))
}

app.use(reports).use(loans)
