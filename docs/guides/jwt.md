# JWT bearer tokens

`@temenosjs/jwt` logs a caller in from a signed token in the `Authorization` header. Use it for a
mobile app or another program that keeps its own token, for an identity provider such as Auth0,
Clerk or Supabase, and for one app of a system that signs people in for the others.

For a website where people sign in with a password, [Better Auth](/guides/auth#better-auth) is less
work: it keeps the login in a cookie that page scripts cannot read. For programs that call you with
a long-lived key, use [API keys](/guides/api-keys).

## Quick start

```bash
tmn add jwt
echo "JWT_SECRET=$(openssl rand -base64 32)" >> .env
```

`tmn add` writes this line in `src/app.ts`, declares `JWT_SECRET` in `src/config/env.ts` and creates
`src/auth/user.ts`, where you say what a user is:

```ts
import { jwt } from '@temenosjs/jwt'

export const app = createApp()
  .use(jwt({ secret: env.JWT_SECRET }))
  .use(memberRoutes)
```

From now on every route that is not `public` needs a token. Its claims are the user:

```ts include=snippets/jwt/login.ts#use
```

```bash
curl http://localhost:3000/members/me -H "Authorization: Bearer eyJhbGciOi..."
# {"id":"m-1","role":"member"}
```

| In the token | In your code |
|---|---|
| `sub` | `user.id` |
| `role` | `user.role`, which the `role` route option checks |
| any other claim, such as `email` | a field of the same name on `user` |
| `iss`, `aud`, `exp`, `iat`, `nbf`, `jti` | left out of `user` |

A `role` or `roles` claim is trusted as the issuer signed it. With an outside identity provider, make
sure people cannot write those claims themselves (in a profile they can edit, for example), or map
the role yourself with the `user` option.

A request without a token, or with one that is expired, forged or made for someone else, is nobody:

```json
{ "statusCode": 401, "error": "Unauthorized", "message": "Unauthorized", "code": "UNAUTHORIZED",
  "requestId": "k3j9x0a1" }
```

## Choose who signs

Give exactly one of these to `jwt()`:

| Option | Who makes the tokens | Use it when |
|---|---|---|
| `secret` | This app | One app signs and checks its own tokens |
| `jwks` | Someone else, with a key pair | An identity provider, or another of your apps, signs people in |
| `privateKey` | This app, for other apps too | Your system has several apps and this one signs people in |

## Log in with an email and a password

The plugin checks tokens. It has no login route, because who may log in is your decision. This is a
complete one: a short access token, and a refresh token to get the next one.

**1. Say once what a token looks like**, so the app signs and checks with the same values:

```ts include=snippets/jwt/login.ts#config
```

**2. Two tables.** The access token is not stored anywhere. The refresh token is, as a hash:

```ts include=snippets/jwt/login.ts#schema
```

This is SQLite; on Postgres use `pgTable` and `timestamp`. Then run `tmn db generate` and
`tmn db migrate`.

**3. The service** checks the password and signs. `hash` and `verify` come from
[`temenos/crypto`](/guides/crypto):

```ts include=snippets/jwt/login.ts#service
```

**4. Refresh and logout.** A refresh token works once and is replaced by a new one:

```ts include=snippets/jwt/login.ts#refresh
```

**5. The routes**, and the app:

```ts include=snippets/jwt/login.ts#routes
```

```ts include=snippets/jwt/login.ts#app
```

The same code in one file, with its imports: [login.ts](https://github.com/temenosjs/temenos/blob/main/docs/snippets/jwt/login.ts).

Try it:

```bash
curl -X POST http://localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"email":"asha@example.com","password":"correct horse"}'
# {"accessToken":"eyJhbGciOi...","refreshToken":"q3Zk..."}
```

The client sends the access token with every request. On a `401` it calls `/auth/refresh` once, keeps
both new tokens and tries again. If that is a `401` too, the person has to log in.

### Why two tokens

A signed token is valid until it expires: nothing is looked up, so nothing can take it back. Keeping
access tokens short (15 minutes here) limits how long a stolen one, or an old role, is of use. The
refresh token is a row in your table, so deleting the row ends the login.

- **A changed role** arrives with the next access token, 15 minutes later at most.
- **Sign someone out everywhere** by deleting their rows in `refresh_tokens`.
- **A copied refresh token** shows itself: when the same one is used twice, both copies stop working.
  A client that sends two refreshes at the same moment looks the same, so make it send one at a time.
- **Delete old rows** with a [cron job](/guides/jobs): those past `expiresAt` are of no use.

**Warning:** in a browser, any script on the page can read a token kept in `localStorage`. For a
website, use a plugin that keeps the login in a cookie.

## Use an identity provider

With `jwks`, the plugin fetches the provider's public keys, keeps them, and fetches them again when
the provider changes its keys. Always set `issuer`, and `audience` when the provider sends one:
without it, a token made for another app of the same provider is accepted. `jwt({ jwks })` without
`audience` logs a warning when the app starts.

A token must carry an `exp` that is a number of seconds; one without it, or with a value that is
not a finite number, is refused.

The `user` option turns the provider's claims into your user. Throw in it to refuse a token (`401`).

### Auth0

```ts include=snippets/jwt/providers.ts#auth0
```

- The issuer ends with a slash. Without it every token is refused.
- Ask Auth0 for a token with your API's `audience`, and send the access token, not the ID token.
- `permissions` is in the token when the API has **Enable RBAC** and **Add Permissions in the Access
  Token** switched on. A small guard checks one:

```ts include=snippets/jwt/providers.ts#permissions
```

### Clerk

```ts include=snippets/jwt/providers.ts#clerk
```

On another origin than Clerk's, the frontend sends the session token itself:
`Authorization: Bearer ${await getToken()}`. The `o` claim is there only while the person has an
organization selected.

### Supabase

```ts include=snippets/jwt/providers.ts#supabase
```

The project has to use asymmetric signing keys (**JWT Signing Keys** in the project's settings). With
the older shared secret, the JWKS address has no keys and every token is refused.

### Any other provider

Open its `https://<issuer>/.well-known/openid-configuration`: `issuer` and `jwks_uri` are the values
of `issuer` and `jwks`. Then decode one token and look at which claim names the user, the role and
the audience.

## Sign for your other apps

A shared `secret` can check tokens and make them, so every app that has it could make an
administrator. With a key pair, one app signs and the others can only check:

```bash
openssl genpkey -algorithm ed25519   # put it in JWT_PRIVATE_KEY; \n for line breaks is fine
```

```ts include=snippets/jwt/keys.ts#signer
```

```ts include=snippets/jwt/keys.ts#sign
```

```ts include=snippets/jwt/keys.ts#verifier
```

The first app serves its public key at `GET /.well-known/jwks.json`; `jwksPath` moves it. Ed25519, EC
(P-256, P-384, P-521) and RSA keys work. For a whole system, see
[security across services](/guides/microservices#security-across-services).

## Change the secret or the key

- **`privateKey`:** take the public half of the current key (`openssl pkey -in old.pem -pubout`), put
  it in `previousKeys` and deploy with the new `privateKey`. Remove it once the last old token has
  expired.
- **`secret`:** there is one at a time, so every access token stops working at the deploy. Clients with
  a refresh token get a new one without anyone logging in again.

## Read the token from somewhere else

`token` replaces the `Authorization: Bearer` header, for example when a proxy in front of the app
checks the login and passes the token on in a header of its own:

```ts
jwt({ jwks, issuer, audience, token: (request) => request.headers.get('x-forwarded-access-token') })
```

**Warning:** do not read it from a cookie. A browser sends cookies by itself, and this plugin leaves
the [CSRF checks](/guides/security#csrf) off. Do not put it in a URL either: URLs end up in logs.

## Test it

```ts include=snippets/jwt/login.test.ts#test
```

## Options

| `jwt()` | Does | Default |
|---|---|---|
| `secret` | Shared secret for `HS256` tokens, 32 bytes or more | one of the three is required |
| `jwks` | Address of the signer's public keys | |
| `privateKey` | PEM private key: signs, and publishes its public half | |
| `previousKeys` | PEM public keys still accepted after a key change | none |
| `jwksPath` | Where the public keys are served with `privateKey`; `''` serves none | `/.well-known/jwks.json` |
| `issuer` | Refuses a token whose `iss` is another | not checked |
| `audience` | Refuses a token whose `aud` does not include it | not checked |
| `user` | Turns the claims into your user | `sub` is `id`, the rest is kept |
| `token` | Finds the token in the request | the `Authorization: Bearer` header |

| `sign(claims, options)` | Does | Default |
|---|---|---|
| `secret` or `privateKey` | What to sign with | one is required |
| `expiresIn` | How long the token is good for: `'15m'`, `'7d'` | `'1h'` |
| `issuer`, `audience` | Written as `iss` and `aud` | none |

## Good to know

- The claims can be read by anyone who has the token. Never put a secret in them.
- A token must have an `exp`. `sign()` always writes one.
- The algorithm is fixed: `HS256` for `secret`, key-pair algorithms for the others, never `none`.
- A token that was checked is trusted for 30 seconds before it is checked again, or until it expires
  if that is sooner.
- It works beside [API keys](/guides/api-keys) and the other login plugins:
  [several ways to sign in](/guides/auth#several-ways-to-sign-in).

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| Every request is `401` | `issuer`, `audience` or the secret is not the one in the token | Decode the token and compare `iss` and `aud` letter by letter |
| `401` for a token without `exp` | An expiry is required | Issue tokens with one |
| `401` for a machine token | It has no `sub` | Map it with `user` |
| `403` for a user with the right role | The role is not a `role` claim | Map it with `user` |
| `jwt() needs a secret…` at startup | None of the three options is set | Check the variable is in `.env` |
| `give one of secret, privateKey and jwks` | Two of them are set | Keep one |
| `the secret is … bytes` in the log | It can be guessed | `openssl rand -base64 32` |
| `privateKey is not a PEM private key` | Line breaks were lost in the variable | Write them as `\n` |

## Related

- [Authentication](/guides/auth)
- [Authorization](/guides/authorization)
- [Hashing and encryption](/guides/crypto)
- [Rate limiting](/guides/rate-limiting#logins-and-password-resets)
- [JWT plugin page](/reference/plugins/jwt)
