import { mailTemplate, t } from 'temenos'

// #region template
// src/modules/loans/loans.mail.tsx: an email is a React component, so the title is escaped for you
export const LoanConfirmation = mailTemplate('loan-confirmation', {
  props: t.Object({ title: t.String(), dueOn: t.String() }),
  subject: (p) => `You borrowed "${p.title}"`,
  render: (p) => (
    <div>
      <p>
        Enjoy <strong>{p.title}</strong>. Please bring it back by {p.dueOn}.
      </p>
    </div>
  ),
})
// #endregion template
