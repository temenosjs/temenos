import { createApp, mail, routes, t } from 'temenos'
import { DueSoon } from './due-soon'

// #region send
export const reminderRoutes = routes('/reminders').post(
  '/',
  async ({ body }) => {
    // sends now; throws if the provider refuses
    await mail.send({
      to: body.email,
      template: DueSoon,
      props: { title: body.title, dueOn: body.dueOn },
    })
    // sends in the background: retried up to 5 times, and never sent twice if the provider supports it
    await mail.queue({
      to: body.email,
      template: DueSoon,
      props: { title: body.title, dueOn: body.dueOn },
    })
    return { ok: true }
  },
  { body: t.Object({ email: t.String(), title: t.String(), dueOn: t.String() }) },
)
// #endregion send

export const app = createApp().use(reminderRoutes)
