// #region routes
// src/modules/members/members.routes.ts
import { routes } from 'temenos'
import { Credentials, Member, MemberError, Token } from './members.schema'
import { membersService } from './members.service'

// `public`: you cannot need a login to log in
export const membersRoutes = routes('/auth', { tag: 'Login', public: true, errors: MemberError })
  .post('/register', ({ body }) => membersService.register(body), {
    body: Credentials,
    response: Member,
    rateLimit: { max: 5, per: '15m' },
  })
  .post('/login', ({ body }) => membersService.login(body), {
    body: Credentials,
    response: Token,
    rateLimit: { max: 5, per: '15m' },
  })
// #endregion routes
