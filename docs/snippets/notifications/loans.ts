import {
  createApp,
  cron,
  defineNotification,
  job,
  notifications,
  notify,
  queue,
  routes,
  runWithContext,
  t,
} from 'temenos'

// stands in for the tables of a real app
const members = [
  { id: 'asha', name: 'Asha', email: 'asha@example.com', phone: '+919876543210' },
  { id: 'ravi', name: 'Ravi', email: 'ravi@example.com', phone: null },
]
const loans = [
  { id: 'loan-1', memberId: 'asha', title: 'Dune', dueOn: '5 Jan', dueInDays: 2 },
  { id: 'loan-2', memberId: 'ravi', title: 'Emma', dueOn: '20 Jan', dueInDays: 17 },
]

// #region define
// src/modules/loans/loans.notifications.ts
export const LoanDue = defineNotification('loan-due', {
  data: t.Object({ loanId: t.String(), title: t.String(), dueOn: t.String() }),
  title: (d) => `"${d.title}" is due soon`,
  body: (d) => `Please return it by ${d.dueOn}.`,
  url: (d) => `/loans/${d.loanId}`,
  channels: { inApp: true, email: true, push: true, sms: 'due-reminder' },
  category: 'reminders',
  optIn: ['sms'], // off until a person turns it on
})
// #endregion define

// #region required
export const NewSignIn = defineNotification('new-sign-in', {
  data: t.Object({ city: t.String() }),
  title: 'New sign-in to your account',
  body: (d) => `Someone signed in from ${d.city}. If it was not you, change your password.`,
  channels: { inApp: true, email: true },
  category: 'security',
  required: ['email'], // people cannot turn this one off
})
// #endregion required

// #region person
declare module 'temenos' {
  interface NotificationUser {
    name?: string // the fields your `users` returns, so the functions below know them
  }
}

export const FineCharged = defineNotification('fine-charged', {
  data: t.Object({ fineId: t.String(), amount: t.String() }),
  title: (d) => `You have a fine of ${d.amount}`,
  url: (d) => `/fines/${d.fineId}`,
  channels: {
    inApp: true,
    email: (d, user) => ({
      subject: `Your library fine: ${d.amount}`,
      text: `Dear ${user.name}, you can pay ${d.amount} in the app.`,
    }),
    push: (d) => ({ body: 'Tap to pay it now.', tag: `fine:${d.fineId}` }),
  },
})
// #endregion person

// #region send
// src/modules/loans/loans.service.ts
export const loanService = {
  async remind(loan: { id: string; memberId: string; title: string; dueOn: string }) {
    await notify(loan.memberId, LoanDue, {
      loanId: loan.id,
      title: loan.title,
      dueOn: loan.dueOn,
    })
  },
}
// #endregion send

// #region key
// every morning, for each book due within three days: one reminder per loan, however often it runs
export const dueReminders = cron('due-reminders', '0 8 * * *', async () => {
  for (const loan of loans.filter((l) => l.dueInDays <= 3)) {
    const data = { loanId: loan.id, title: loan.title, dueOn: loan.dueOn }
    await notify(loan.memberId, LoanDue, data, { key: `due:${loan.id}` })
  }
})
// #endregion key

// #region many
export const NewBook = defineNotification('new-book', {
  data: t.Object({ bookId: t.String(), title: t.String() }),
  title: (d) => `New in the library: ${d.title}`,
})

// a job per 200 people, so a failure repeats one batch, and `key` skips those who already got it
export const announceBook = job(
  'announce-book',
  async (p: { ids: string[]; book: { bookId: string; title: string } }) => {
    await notify(p.ids, NewBook, p.book, { key: `new:${p.book.bookId}` })
  },
)

export async function announce(ids: string[], book: { bookId: string; title: string }) {
  for (let i = 0; i < ids.length; i += 200) {
    await queue.add(announceBook, { ids: ids.slice(i, i + 200), book })
  }
}
// #endregion many

export const loanRoutes = routes('/loans').post(
  '/:id/remind',
  async ({ params }) => {
    const loan = loans.find((l) => l.id === params.id)
    if (loan) await loanService.remind(loan)
  },
  { params: t.Object({ id: t.String() }) },
)

// #region app
// src/app.ts: after the database, queue, mail, SMS and push plugins, before your modules
export const app = createApp()
  .use(
    notifications({
      types: [LoanDue, NewSignIn, FineCharged, NewBook],
      // how to find people by id; a query on your users table in a real app
      users: (ids) => members.filter((m) => ids.includes(m.id)),
      appUrl: 'https://library.example', // makes links in emails complete
    }),
  )
  .use(dueReminders)
  .use(announceBook)
  .use(loanRoutes)
// #endregion app

// #region script
// a script has no request, so say which app it works for
export const chargeFine = () =>
  runWithContext(app, () => notify('asha', FineCharged, { fineId: 'fine-1', amount: '₹20' }))
// #endregion script
