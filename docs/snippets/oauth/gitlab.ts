import { type OAuthProvider, oauth } from '@temenosjs/oauth'
import { createApp, routes } from 'temenos'

const env = { GITLAB_CLIENT_ID: 'id', GITLAB_CLIENT_SECRET: 'secret' }

// #region provider
// src/auth/gitlab.ts
export function gitlab(clientId: string, clientSecret: string): OAuthProvider {
  return {
    name: 'gitlab', // served at /auth/gitlab/login and /auth/gitlab/callback
    envNames: { clientId: 'GITLAB_CLIENT_ID', clientSecret: 'GITLAB_CLIENT_SECRET' },
    options: { clientId, clientSecret },
    scopes: ['openid', 'email', 'profile'],
    pkce: true,
    authorizeUrl: 'https://gitlab.com/oauth/authorize',
    tokenUrl: 'https://gitlab.com/oauth/token',
    authorizeParams: {},
    async profile(accessToken) {
      const response = await fetch('https://gitlab.com/oauth/userinfo', {
        headers: { authorization: `Bearer ${accessToken}` },
      })
      if (!response.ok) throw new Error(`gitlab userinfo answered ${response.status}`)
      const person = (await response.json()) as Record<string, unknown>
      return {
        provider: 'gitlab',
        id: String(person.sub),
        ...(typeof person.email === 'string' && { email: person.email }),
        emailVerified: person.email_verified === true,
        ...(typeof person.name === 'string' && { name: person.name }),
        raw: person,
      }
    },
  }
}
// #endregion provider

// #region staff
// src/app.ts: only people of the library's own domain
export const app = createApp()
  .use(
    oauth({
      providers: [gitlab(env.GITLAB_CLIENT_ID, env.GITLAB_CLIENT_SECRET)],
      onLogin: ({ id, email, emailVerified }) =>
        emailVerified && email?.endsWith('@library.example')
          ? { id: `gitlab:${id}`, role: 'admin' }
          : null,
      sessionTtl: 8 * 3600, // seconds: sign in again every working day
    }),
  )
  // #endregion staff
  .use(routes('/me').get('/', ({ user }) => user))
