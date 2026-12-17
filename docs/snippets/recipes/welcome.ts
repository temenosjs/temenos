import { createApp, emit, event, mail, on, routes, t } from 'temenos'
import { Email } from 'temenos/schemas'

const members = new Map<string, { name: string; email: string }>() // a table in a real app

// #region welcome
// members.schema.ts: what happened, and the data a listener needs
export const MemberJoined = event(
  'member.joined',
  t.Object({ name: t.String(), email: t.String() }),
)

// members.routes.ts: sign-up answers at once; the mail is not its business
export const memberRoutes = routes('/members', { public: true }).post(
  '/',
  ({ body }) => {
    members.set(body.email, body)
    emit(MemberJoined, body)
    return { joined: true }
  },
  { body: t.Object({ name: t.String({ minLength: 1 }), email: Email() }) },
)

// members.listeners.ts: runs after the response, and the mail is queued and retried on its own
export const welcome = on(MemberJoined, async function sendWelcome({ name, email }) {
  await mail.queue({
    to: email,
    subject: `Welcome to the library, ${name}`,
    html: `<p>Your card is ready. Borrow up to 3 books at a time.</p>`,
  })
})

export const app = createApp().use(welcome).use(memberRoutes)
// #endregion welcome
