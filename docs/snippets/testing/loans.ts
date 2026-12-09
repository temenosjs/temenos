import { createApp, mail, routes, t } from 'temenos'

// #region app
export const loanRoutes = routes('/loans', { tag: 'Loans' })
  .get('/', ({ user }) => ({ memberId: user.id }))
  .post(
    '/',
    async ({ body, user }) => {
      await mail.send({ to: 'member@example.com', subject: `Borrowed ${body.bookId}` })
      return { memberId: user.id, bookId: body.bookId }
    },
    { body: t.Object({ bookId: t.String() }) },
  )

export const app = createApp().use(loanRoutes)
// #endregion app
