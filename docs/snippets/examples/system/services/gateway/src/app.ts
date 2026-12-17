// #region app
// services/gateway/src/app.ts: the one address the outside world talks to
import { gateway } from '@temenosjs/gateway'
import { jwt } from '@temenosjs/jwt'
import { createApp } from 'temenos'
import { env } from './config/env'

export const app = createApp({ service: { name: 'gateway' }, docs: { title: 'Library API' } })
  // checks each login once, with the public key the members service publishes
  .use(jwt({ jwks: `${env.MEMBERS_URL}/.well-known/jwks.json`, issuer: 'members' }))
  .use(
    gateway({
      routes: {
        '/catalog': 'catalog', // GET /catalog/books goes to the catalog as GET /books
        '/members': 'members', // /members/accounts/sessions, /members/fines
        '/lending': 'loans', // POST /lending/loans goes to the loans service as POST /loans
      },
      rateLimit: { max: 120, per: '1m', by: 'user' },
    }),
  )

export type App = typeof app
// #endregion app
