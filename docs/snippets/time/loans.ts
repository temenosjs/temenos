import { createApp, routes } from 'temenos'
import { addMinutes, formatLocal, hoursBefore, hoursUntil, localDay } from 'temenos/time'

// #region app
export const app = createApp({ timezone: 'Asia/Kolkata' }).use(
  routes('/loans', { public: true }).get('/due', () => {
    const dueAt = new Date('2026-03-10T20:30:00Z') // stored as a moment in time (UTC)
    return {
      dueDay: localDay(dueAt), // '2026-03-11': the day in Kolkata, not in UTC
      dueText: formatLocal(dueAt, 'DD/MM/YYYY HH:mm'), // '11/03/2026 02:00'
      remindAt: hoursBefore(dueAt, 24), // when to send the reminder
      graceEnds: addMinutes(dueAt, 15),
      hoursLeft: hoursUntil(dueAt, new Date('2026-03-10T08:30:00Z')), // 12
    }
  }),
)
// #endregion app
