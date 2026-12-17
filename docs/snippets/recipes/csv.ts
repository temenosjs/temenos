import { createApp, routes } from 'temenos'

const loans = [
  { id: 1, member: 'Asha', title: 'Malgudi Days', dueOn: '2026-12-24' },
  { id: 2, member: 'Ravi', title: 'Swami and Friends, a novel', dueOn: '2026-12-28' },
] // a query in a real app

// #region csv
// a cell with a comma, a quote or a new line goes in quotes, with its quotes doubled;
// a cell that starts with = + - @ gets a ' so a spreadsheet does not run it as a formula
const cell = (value: string | number) => {
  const text = String(value).replace(/^[=+\-@]/, "'$&")
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export const reportRoutes = routes('/reports', { tag: 'Reports' }).get(
  '/loans.csv',
  () => {
    const rows = [['id', 'member', 'title', 'due on'], ...loans.map((l) => Object.values(l))]
    return new Response(rows.map((r) => r.map(cell).join(',')).join('\n'), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="loans.csv"',
      },
    })
  },
  { role: 'admin' },
)
// #endregion csv

export const app = createApp().use(reportRoutes)
