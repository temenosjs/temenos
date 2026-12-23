# @temenosjs/jwt

Bearer-token authentication for Temenos JS. A verified token's claims become the logged-in user.

## Install

```bash
tmn add jwt     # or: bun add @temenosjs/jwt
```

Then set `JWT_SECRET` to 32 random bytes: `openssl rand -base64 32`.

## Usage

Tokens this app signs itself:

```ts
import { jwt } from '@temenosjs/jwt'

export const app = createApp()
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(memberRoutes)
```

`sub` is the user's id, and every other claim rides along, so a `role` claim is the role. Callers send
`Authorization: Bearer <token>`. A forged, expired or unreadable token is nobody: `401`, never a `500`.

### Write a login route

With `secret` or `jwks` the plugin mounts no routes. Check the password your own way, then `sign()`:

```ts
import { sign } from '@temenosjs/jwt'

export const authRoutes = routes('/auth', { public: true }).post(
  '/login',
  async ({ body }) => {
    const member = await memberService.checkPassword(body.email, body.password)
    const claims = { sub: member.id, role: member.role }
    return { token: await sign(claims, { secret: env.JWT_SECRET, expiresIn: '15m' }) }
  },
  { body: t.Object({ email: Email(), password: t.String() }), rateLimit: { max: 10, per: '15m' } },
)
```

A token cannot be taken back before it expires, so keep it short and add a refresh token. The
[JWT guide](https://temenosjs.github.io/temenos/guides/jwt#log-in-with-an-email-and-a-password) has the whole login, tables included.

### Use an identity provider

```ts
app.use(
  jwt({
    jwks: 'https://issuer.example.com/.well-known/jwks.json',
    issuer: 'https://issuer.example.com',
    audience: 'library-api',
    // optional: turn the provider's claims into your user
    user: (claims) => ({ id: claims.sub as string, role: 'member' }),
  }),
)
```

Ready settings for [Auth0](https://temenosjs.github.io/temenos/guides/jwt#auth0), [Clerk](https://temenosjs.github.io/temenos/guides/jwt#clerk) and [Supabase](https://temenosjs.github.io/temenos/guides/jwt#supabase) are in the guide.

### Sign for your other apps

With a key pair, one app signs and the others can only check:

```ts
// the app that signs people in; it serves its public key at /.well-known/jwks.json
app.use(jwt({ privateKey: env.JWT_PRIVATE_KEY, issuer: 'members' }))
const token = await sign({ sub: member.id, role: member.role }, { privateKey: env.JWT_PRIVATE_KEY, issuer: 'members' })

// every other app
app.use(jwt({ jwks: `${env.MEMBERS_URL}/.well-known/jwks.json`, issuer: 'members' }))
```

Make the key with `openssl genpkey -algorithm ed25519`. EC and RSA keys work too.

## Options

Give one of `secret`, `jwks` and `privateKey`.

| Option | Does | Default |
|---|---|---|
| `secret` | Shared secret for `HS256` tokens, 32 bytes or more | |
| `jwks` | Address of the signer's public keys | |
| `privateKey` | PEM private key: this app signs, and publishes its public half | |
| `previousKeys` | PEM public keys still accepted after a key change | none |
| `jwksPath` | Where the public keys are served with `privateKey` | `/.well-known/jwks.json` |
| `issuer` | Refuses a token whose `iss` is another | not checked |
| `audience` | Refuses a token whose `aud` does not include it | not checked |
| `user` | Turns the claims into your user; throw to refuse the token | `sub` is `id`, the rest is kept |
| `token` | Finds the token in the request | the `Authorization: Bearer` header |

`sign(claims, { secret | privateKey, expiresIn, issuer, audience })` makes a token; `expiresIn` is
`'1h'` unless you say otherwise.

## Good to know

- A token must have an `exp`, and the algorithm is fixed by the option you use, never by the token.
- A token that verified is trusted for 30 seconds, or until its `exp` if that is sooner. A token that
  failed is never remembered.
- It reports `cookieBased: false`, so the CSRF checks stay off. Do not read tokens from a cookie.

See the [JWT guide](https://temenosjs.github.io/temenos/guides/jwt).
