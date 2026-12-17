# @temenosjs/jwt

Bearer-token authentication for Temenos. A verified token's claims become the logged-in user.

```bash
bun add @temenosjs/jwt
```

```ts
import { jwt } from '@temenosjs/jwt'

// tokens this app signs itself
export const app = createApp().use(jwt({ secret: env.JWT_SECRET })).use(memberRoutes)

// …or an identity provider that signs with a key pair
app.use(jwt({ jwks: 'https://issuer.example.com/.well-known/jwks.json', issuer, audience }))

// …or the service of your system that signs in users, with its own key pair:
// it serves its public keys at /.well-known/jwks.json for the other services' `jwks`
app.use(jwt({ privateKey: env.JWT_PRIVATE_KEY, issuer: 'members' }))
const token = await sign({ sub: member.id, role: member.role }, { privateKey: env.JWT_PRIVATE_KEY, issuer: 'members' })
```

- `sub` is the user's id; every other claim rides along, so a `role` claim is the role.
- A forged, expired or unreadable token is **nobody** — `401`, never a `500`.
- `issuer` and `audience` are checked when given; `user()` maps claims your own way.
- A token that verified is trusted for 30 seconds, or until its `exp` if that is sooner, so a client
  sending the same token does not pay for the signature check on every request. A token that failed
  is never remembered.
- Nothing is mounted with `secret` or `jwks`: an app that runs its own login calls `sign()` in its route.
- With `privateKey` (PEM: Ed25519, EC P-256 or RSA; `openssl genpkey -algorithm ed25519`) the app
  serves `GET /.well-known/jwks.json` (`jwksPath` to move it). List old public keys in
  `previousKeys` while their tokens run out after a key change ([microservices](https://temenosjs.github.io/temenos/guides/microservices#security-across-services)).
- Reports `cookieBased: false`, so the CSRF checks stay off for bearer tokens.

See the [authentication guide](https://temenosjs.github.io/temenos/guides/auth).
