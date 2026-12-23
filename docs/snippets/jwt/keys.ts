import { generateKeyPairSync } from 'node:crypto'
import { jwt, sign } from '@temenosjs/jwt'
import { createApp, routes, t } from 'temenos'

const pair = () =>
  generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
export const old = pair()
export const env = {
  JWT_PRIVATE_KEY: pair().privateKey,
  JWT_PREVIOUS_KEY: old.publicKey,
  MEMBERS_URL: process.env.MEMBERS_URL ?? 'http://members:3000',
}

const sessionRoutes = routes('/session', { public: true }).post(
  '/',
  async ({ body }) => {
    const member = { id: body.id, role: 'member' }
    // #region sign
    const token = await sign(
      { sub: member.id, role: member.role },
      { privateKey: env.JWT_PRIVATE_KEY, issuer: 'members' },
    )
    // #endregion sign
    return { token }
  },
  { body: t.Object({ id: t.String() }) },
)

// #region signer
// the app that signs people in; it also serves GET /.well-known/jwks.json
export const membersApp = createApp()
  .use(
    jwt({
      privateKey: env.JWT_PRIVATE_KEY,
      issuer: 'members',
      previousKeys: [env.JWT_PREVIOUS_KEY], // only while you change keys
    }),
  )
  .use(sessionRoutes)
// #endregion signer

// #region verifier
// every other app: it can check a token, and could never make one
export const loansApp = createApp()
  .use(jwt({ jwks: `${env.MEMBERS_URL}/.well-known/jwks.json`, issuer: 'members' }))
  .use(routes('/loans').get('/', ({ user }) => ({ memberId: user.id, loans: [] })))
// #endregion verifier
