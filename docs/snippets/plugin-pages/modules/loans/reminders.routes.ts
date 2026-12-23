// #region routes
// src/modules/loans/reminders.routes.ts
import { routes, sms, t } from 'temenos'
import { Phone } from 'temenos/schemas'

export const reminderRoutes = routes('/reminders').post(
  '/',
  async ({ body }) => {
    await sms.queue({
      to: body.phone, // '98765 43210' became '+919876543210'
      template: 'due-reminder', // the name you gave it in app.ts
      variables: { title: body.title, dueOn: body.dueOn },
    })
    return { queued: true }
  },
  { body: t.Object({ phone: Phone({ country: 'IN' }), title: t.String(), dueOn: t.String() }) },
)
// #endregion routes
