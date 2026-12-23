# Sign in with Google or GitHub

`@temenosjs/oauth` adds "Sign in with Google" and "Sign in with GitHub" and keeps people signed in with
a signed cookie. There is no password and no table of the plugin's own: you decide which member a
Google or GitHub account belongs to.

Choose [Better Auth](/guides/auth#better-auth) instead when you also want passwords, passkeys or
two-factor codes, a list of someone's sessions, or to sign one person out from the server.

## Quick start

**1. Add the plugin.** Do you want only one of the two? Remove the other from `providers`, or the app
will not start without its credentials.

```bash
tmn add oauth
echo "SESSION_SECRET=$(openssl rand -base64 32)" >> .env
```

**2. Get credentials from Google.** In the [Google Cloud console](https://console.cloud.google.com/auth/clients):

1. Choose or create a project, and fill in **Branding** the first time.
2. Under **Audience**, choose **External** for anyone with a Google account, or **Internal** for the
   people of your own Google Cloud organization.
3. Under **Clients**, press **Create client** and choose **Web application**.
4. Add `http://localhost:3000/auth/google/callback` to **Authorized redirect URIs**.
5. Copy the client ID and the secret into `.env`. The secret is shown only now.

**3. Get credentials from GitHub.** In [Developer settings](https://github.com/settings/developers),
**OAuth apps**, press **New OAuth app**, set the **Authorization callback URL** to
`http://localhost:3000/auth/github/callback`, register it and generate a client secret.

```bash
# .env
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
```

**4. Try it.** Run `tmn dev` and open `http://localhost:3000/auth/google/login`. After Google you
are back on `/`, signed in.

The plugin serves these routes:

| Route | Does |
|---|---|
| `GET /auth/google/login`, `GET /auth/github/login` | Sends the browser to the provider |
| `GET /auth/google/callback`, `GET /auth/github/callback` | Where the provider sends it back; calls `onLogin` and sets the cookie |
| `POST /auth/logout` | Clears the cookie (`204`) |

## Keep your members in a table

`onLogin` receives who signed in and returns your user. What `tmn add` writes makes an id from the
account and stores nothing. A real app looks the person up.

```ts include=snippets/oauth/app.ts#schema
```

This is SQLite; on Postgres use `pgTable` and `boolean`. The service finds the member, or links the
account to one, or creates one:

```ts include=snippets/oauth/app.ts#service
```

```ts include=snippets/oauth/app.ts#app
```

The same code in one file, with its imports: [app.ts](https://github.com/temenosjs/temenos/blob/main/docs/snippets/oauth/app.ts).

The `profile` has:

| Field | |
|---|---|
| `provider`, `id` | The account. `id` never changes, so this pair is the key to store |
| `email` | May be missing, and people change it. With GitHub it is the primary address, also when it is private |
| `emailVerified` | `true` only when the provider checked the address |
| `name`, `avatar` | For showing. Either may be missing |
| `raw` | The provider's own answer |

**Warning:** never find a member by an email that is not verified. Someone could enter a member's
address at the provider and end up in that member's account.

## Links and buttons

Signing in is a page visit, not a `fetch()`: use a link. `redirect` says where to land afterwards.

```html
<a href="/auth/google/login?redirect=/loans">Sign in with Google</a>
<a href="/auth/github/login?redirect=/loans">Sign in with GitHub</a>

<button onclick="fetch('/auth/logout', { method: 'POST' }).then(() => location.assign('/'))">
  Sign out
</button>
```

`redirect` takes a path of the same site. Anything else is ignored and the person lands on
`redirectTo`, so a link in a mail cannot send them to another site after they sign in.

To know who is signed in, let the page call a route of yours, such as `/me`. A `401` means nobody.

## A frontend on another address

```ts include=snippets/oauth/app.ts#frontend
```

The page calls the API with `fetch('https://api.library.example/me', { credentials: 'include' })`.

Both addresses must be on the same site, such as `app.` and `api.` of one domain: the cookie is
`SameSite=Lax`, and a browser does not send it with a `fetch()` from an unrelated domain. When the two
domains have nothing in common, serve the API through the frontend's domain (a proxy path like
`/api`).

## In production

- **Set `APP_URL`** (or `baseUrl`) to the public address, `https://library.example`. The callback
  address is made from it, and an `https` address is what marks the cookie `Secure`. In production
  one of them is required: the app does not start without it. While developing, the address of the
  request is used when neither is set.
- **Register the production callback** with both providers:
  `https://library.example/auth/google/callback` and `…/auth/github/callback`. Google and GitHub both
  accept several, but a separate client for each environment keeps the secrets apart.
- **Publish the Google app.** An external app starts in **Testing**, where only the test users you
  list under **Audience** can sign in.
- **Give every instance the same `SESSION_SECRET`.** Nothing else is shared between them.

## Roles, suspending and signing out

The cookie holds the user `onLogin` returned, signed so that it cannot be changed. Nothing is looked
up on later requests, which has two results:

- A new role, or a suspension, counts from the next sign-in. Where that is too late, look the member
  up in a [guard](/guides/authorization):

```ts include=snippets/oauth/app.ts#fresh
```

- `POST /auth/logout` clears the cookie in that browser. A copy of the cookie would work until it
  expires. A shorter `sessionTtl` limits that, and a new `SESSION_SECRET` signs everyone out.

## Only your own people

Return `null` from `onLogin` for anyone who may not come in. They get:

```json
{ "statusCode": 403, "error": "Forbidden", "message": "This account may not sign in",
  "code": "OAUTH_REFUSED", "requestId": "k3j9x0a1" }
```

For an internal tool, compare the domain of a verified email, as in the example below. With Google,
also choose the **Internal** audience: then Google itself refuses everyone outside your organization.

## Another provider

A provider is an object, so you can write one for any service that speaks OAuth 2. This is GitLab:

```ts include=snippets/oauth/gitlab.ts#provider
```

```ts include=snippets/oauth/gitlab.ts#staff
```

Pass its credentials yourself: the plugin reads only the Google and GitHub variables.

For GitHub Enterprise Server, keep `github()` and give it your server's `endpoints`: `authorize`,
`token`, `userinfo` and `emails`.

## Test it

Tests never need Google or GitHub. Call the sign-in rules with a profile, and log in with a fake user
for everything after:

```ts include=snippets/oauth/oauth.test.ts#test
```

To run the whole trip against a stand-in server, point `endpoints` of `google()` and `github()` at it.

## Options

| `oauth()` | Does | Default |
|---|---|---|
| `providers` | `google()`, `github()` or your own | required |
| `onLogin(profile)` | Returns your user, or `null` to refuse | required |
| `baseUrl` | The app's public address | `APP_URL`; outside production, else the request's |
| `prefix` | Where the routes are | `'/auth'` |
| `redirectTo` | Where people land after signing in | `'/'` |
| `sessionTtl` | How long a sign-in lasts, in seconds | 7 days |
| `cookieName` | The cookie's name | `'temenos_session'` |

| `google()`, `github()` | Does | Default |
|---|---|---|
| `clientId`, `clientSecret` | The credentials | `GOOGLE_CLIENT_ID`, `GITHUB_CLIENT_ID` and so on |
| `scopes` | Replaces what is asked for | `openid email profile`; `read:user user:email` |
| `endpoints` | Other addresses of the provider | the public ones |

## Good to know

- `SESSION_SECRET` needs 32 characters or more; the app does not start with less.
- The cookie is signed, not encrypted: whoever has it can read the user in it. A browser keeps about
  4 KB per cookie, so return an id and a role, not a whole profile.
- Because the login is a cookie, a `POST`, `PUT`, `PATCH` or `DELETE` from another site is refused
  (`403 CSRF_REJECTED`). See [CSRF](/guides/security#csrf).
- The provider's access token is not kept. The plugin signs people in; it does not read their calendar
  or their repositories.
- A sign-in has to be finished within 10 minutes, in the browser that started it.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `google needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET` | A provider without credentials | Set both, or remove `google()` |
| Google: `redirect_uri_mismatch` | The callback is not registered exactly so: `http` or `https`, port and path count | Register `<address>/auth/google/callback`, and set `APP_URL` behind a proxy |
| `401 OAUTH_DENIED` | The person pressed Cancel, or the provider refused the request | Offer the sign-in link again. For anything but a cancel, the log has the provider's reason |
| `400 OAUTH_STATE_INVALID` | It took more than 10 minutes, came back in another browser, or started on another address than `APP_URL` (`127.0.0.1` and `localhost` are two) | Start again from the login link |
| `401 OAUTH_EXCHANGE_FAILED` | A wrong client secret, or the provider could not be reached | The log says why, for example `token exchange answered 401: invalid_client`: copy the secret again, or make a new one |
| `403 OAUTH_REFUSED` | `onLogin` returned `null` | Intended, or check your rule |
| Signed in, but the next request is `401` | A `fetch()` to another origin without `credentials: 'include'`, or an unrelated domain | See [a frontend on another address](#a-frontend-on-another-address) |
| `403 CSRF_REJECTED` | The frontend's origin is not allowed | Add it to `security.cors.origins` |

## Related

- [Authentication](/guides/auth)
- [Security defaults](/guides/security)
- [Authorization](/guides/authorization)
- [OAuth plugin page](/reference/plugins/oauth)
