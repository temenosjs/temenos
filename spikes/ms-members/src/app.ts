import { createApp, errors, routes, t } from 'temenos'

export const MemberError = errors({
  NOT_FOUND: [404, 'Member not found'],
  SUSPENDED: [403, 'Member is suspended'],
})

const Standing = t.Object({ memberId: t.String(), canBorrow: t.Boolean(), finesDue: t.Number() })

export const memberRoutes = routes('/members', { errors: MemberError, tag: 'Members' }).get(
  '/:id/standing',
  ({ params }) => {
    if (params.id === 'm-0') throw MemberError.NOT_FOUND()
    if (params.id === 'm-9') throw MemberError.SUSPENDED()
    return { memberId: params.id, canBorrow: true, finesDue: 0 }
  },
  { public: true, response: Standing },
)

export const app = createApp({ ops: { ready: false } }).use(memberRoutes)
export type App = typeof app
