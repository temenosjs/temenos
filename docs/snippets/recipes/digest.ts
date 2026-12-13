import { createApp, cron, mail } from 'temenos'

// a query in a real app
const overdue = (): { email: string; title: string; days: number }[] => [
  { email: 'ann@example.com', title: 'Emma', days: 3 },
  { email: 'bo@example.com', title: 'Persuasion', days: 1 },
]

// #region digest
// Every morning at 08:00 in India, on one server only, send each member their overdue books.
export const overdueDigest = cron(
  'overdue-digest',
  '0 8 * * *',
  async () => {
    for (const { email, title, days } of overdue()) {
      // queued: each mail is retried on its own, and one failure does not stop the others
      await mail.queue({
        to: email,
        subject: `"${title}" is ${days} day${days === 1 ? '' : 's'} overdue`,
        html: `<p>Please return <strong>${title}</strong>.</p>`,
      })
    }
  },
  { timezone: 'Asia/Kolkata' },
)

export const app = createApp().use(overdueDigest)
// #endregion digest
