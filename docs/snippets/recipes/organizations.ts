import { createApp, requireMembership, routes, t, tenantFromPath } from 'temenos'

const members = [
  { userId: 'asha', org: 'kochi-readers' },
  { userId: 'ravi', org: 'pune-readers' },
] // Better Auth's `member` table, or your own, in a real app

// #region organizations
// members.service.ts: is this user in that organization?
export const memberService = {
  async isMember(userId: string, org: string) {
    return members.some((m) => m.userId === userId && m.org === org)
  },
}

// app.ts: the organization is in the path, /orgs/<org>/...
export const app = createApp({ tenant: tenantFromPath('/orgs') }).use(
  // shelves.routes.ts: members only; anyone else gets 404, before the body is validated
  routes('/orgs/:org/shelves', {
    guard: requireMembership((user, org) => memberService.isMember(user.id, org)),
  }).post('/', ({ body, params }) => ({ org: params.org, name: body.name }), {
    body: t.Object({ name: t.String({ minLength: 1 }) }),
  }),
)
// #endregion organizations
