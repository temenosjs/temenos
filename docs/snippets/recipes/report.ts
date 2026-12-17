import { createApp, defineChannel, job, queue, realtime, routes, t } from 'temenos'

export const reports = new Map<string, string>() // a table or a file in storage in a real app

// #region report
// reports.schema.ts: what the browser hears when its report is done
export const reportReady = defineChannel('report-ready', t.Object({ reportId: t.String() }))

// reports.service.ts: the slow part, in a job that is retried if it fails
export const buildReport = job('build-report', async (p: { reportId: string; userId: string }) => {
  reports.set(p.reportId, 'id,title\n1,Malgudi Days') // minutes of work in a real app
  await realtime.publish(reportReady, { reportId: p.reportId }, { to: { userId: p.userId } })
})

// reports.routes.ts: ask for a report, then listen for it
export const reportRoutes = routes('/reports', { tag: 'Reports' })
  .post('/', async ({ user }) => {
    const reportId = crypto.randomUUID()
    await queue.add(buildReport, { reportId, userId: user.id })
    return { reportId } // answered at once: 201 while the job runs
  })
  .get('/updates', ({ request }) => realtime.stream(reportReady, request))
// #endregion report

export const app = createApp().use(buildReport).use(reportRoutes)
