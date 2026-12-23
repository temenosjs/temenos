// #region routes
// src/modules/loans/reminder-mails.routes.ts
import { mail, routes, t } from 'temenos'

export const reminderMailRoutes = routes('/reminder-mails').post(
  '/',
  async ({ body }) => {
    await mail.queue({
      to: body.email,
      subject: `"${body.title}" is due on ${body.dueOn}`,
      text: `Please return "${body.title}" by ${body.dueOn}.`,
    })
    return { queued: true }
  },
  {
    body: t.Object({ email: t.String({ format: 'email' }), title: t.String(), dueOn: t.String() }),
  },
)
// #endregion routes
