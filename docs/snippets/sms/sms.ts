import { createApp, routes, sms, t } from 'temenos'
import { Phone } from 'temenos/schemas'

// #region send
export const reminderRoutes = routes('/reminders').post(
  '/',
  async ({ body }) => {
    // the template is registered with the SMS provider; the variables fill its blanks
    await sms.queue({
      to: body.phone,
      template: 'due-reminder',
      variables: { title: body.title, dueOn: body.dueOn },
    })
    return { ok: true }
  },
  { body: t.Object({ phone: Phone({ country: 'IN' }), title: t.String(), dueOn: t.String() }) },
)
// #endregion send

export const app = createApp().use(reminderRoutes)
