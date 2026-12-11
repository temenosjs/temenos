import { mailTemplate, t } from 'temenos'

// #region template
// loan.mail.tsx: an email is a React component; mailTemplate adds the data it needs and its subject
const DueSoonEmail = ({ title, dueOn }: { title: string; dueOn: string }) => (
  <div>
    <h1>Your book is due soon</h1>
    <p>
      Please return <strong>{title}</strong> by {dueOn}.
    </p>
  </div>
)

export const DueSoon = mailTemplate('due-soon', {
  props: t.Object({ title: t.String(), dueOn: t.String() }),
  subject: (p) => `"${p.title}" is due on ${p.dueOn}`,
  render: (p) => <DueSoonEmail {...p} />,
})
// #endregion template
