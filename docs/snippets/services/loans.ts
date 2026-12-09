import { createApp, definePlugin, Mail, mail, routes, t } from 'temenos'

// #region service
// loan.service.ts: depends on `mail`, never on a vendor
export const loanService = {
  async remind(member: { email: string; name: string }, title: string) {
    await mail.send({
      to: member.email,
      subject: `${title} is due soon`,
      html: `<p>Hi ${member.name}, please return ${title}.</p>`,
    })
  },
}
// #endregion service

// #region provider
export const outbox: string[] = []

// a provider plugin (normally installed from a package such as Resend or SES)
const printMail = definePlugin({
  name: 'print-mail',
  provides: Mail,
  setup: ({ provide }) =>
    provide(Mail, {
      send: async ({ to, subject }) => {
        outbox.push(`${String(to)}: ${subject}`)
        return { id: String(outbox.length) }
      },
    }),
})

export const app = createApp()
  .use(printMail()) // add providers before the modules that use them
  .use(
    routes('/loans', { public: true }).post(
      '/:id/remind',
      async () => {
        await loanService.remind({ email: 'ann@example.com', name: 'Ann' }, 'Dune')
        return { sent: true }
      },
      { response: t.Object({ sent: t.Boolean() }) },
    ),
  )
// #endregion provider
