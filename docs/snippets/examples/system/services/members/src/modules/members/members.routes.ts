// services/members/src/modules/members/members.routes.ts
import { routes, t } from 'temenos'
import { Join, Login, Member, MemberError, Standing } from './members.schema'
import { memberService } from './members.service'

// #region routes
// public: join and sign in. The token they get works at the gateway, for every service.
export const memberRoutes = routes('/accounts', { errors: MemberError })
  .post('/', ({ body }) => memberService.join(body), { public: true, body: Join, response: Member })
  .post('/sessions', ({ body }) => memberService.login(body), {
    public: true,
    body: Login,
    response: t.Object({ token: t.String() }),
  })
  .get('/me', ({ user }) => memberService.get(user.id), { response: Member })

// internal: only other services of the system may call it, never a browser or the gateway
export const memberInternalRoutes = routes('/internal/members', {
  internal: true,
  errors: MemberError,
}).get('/:id/standing', ({ params }) => memberService.standing(params.id), {
  response: Standing,
})
// #endregion routes
