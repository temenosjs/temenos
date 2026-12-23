# @temenosjs/oauth

Sign in with Google or GitHub, and keep people signed in with a signed cookie. No password, no user table in the plugin.

## Install

```bash
tmn add oauth     # or: bun add @temenosjs/oauth
```

## Usage

```ts
import { github, google, oauth } from '@temenosjs/oauth'

export const app = createApp()
  .use(
    oauth({
      providers: [google(), github()],
      // find or create your own member; return null to refuse this person (403)
      onLogin: async (profile) => {
        const member = await memberService.signIn(profile)
        return { id: member.id, role: member.role }
      },
    }),
  )
  .use(loanModule)
```

### Get the credentials

| | Where | Callback address to register |
|---|---|---|
| Google | [Google Cloud console](https://console.cloud.google.com/auth/clients), a **Web application** client | `http://localhost:3000/auth/google/callback` |
| GitHub | [Developer settings](https://github.com/settings/developers), **OAuth apps** | `http://localhost:3000/auth/github/callback` |

```bash
# .env
SESSION_SECRET=...          # openssl rand -base64 32
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
APP_URL=https://library.example     # in production
```

`APP_URL` is the public address of the app; in production it (or `baseUrl`) is required. Register its two callback addresses as well.

### Link to it

```html
<a href="https://library.example/auth/google/login?redirect=/loans">Sign in with Google</a>
<a href="https://library.example/auth/github/login?redirect=/loans">Sign in with GitHub</a>
```

| Route | Does |
|---|---|
| `GET /auth/{provider}/login` | Sends the browser to the provider; `?redirect=/path` says where to land after |
| `GET /auth/{provider}/callback` | Where the provider sends it back; calls `onLogin` and sets the cookie |
| `POST /auth/logout` | Clears the cookie |

### Know who signed in

`onLogin` receives `{ provider, id, email, emailVerified, name, avatar, raw }`. Store `provider` and `id`
together: they never change. Use the email to find an existing member only when `emailVerified` is
`true`.

What you return is the `user` of every later request. It is kept in the cookie, so return an id and a
role, not a whole profile. A role you change later counts from the next sign-in.

## Options

| Option | Does | Default |
|---|---|---|
| `providers` | `google()`, `github()` or your own | required |
| `onLogin(profile)` | Returns your user, or `null` to refuse | required |
| `baseUrl` | The app's public address | `APP_URL`; outside production, else the request's |
| `prefix` | Where the routes are | `'/auth'` |
| `redirectTo` | Where people land after signing in | `'/'` |
| `sessionTtl` | How long a sign-in lasts, in seconds | 7 days |
| `cookieName` | The cookie's name | `'temenos_session'` |

`google()` and `github()` take `clientId`, `clientSecret`, `scopes` and `endpoints`.

The session cannot be revoked before it expires. The guide shows a guard that reads the member again,
a frontend on another address, a provider of your own (GitLab) and tests.

See the [Google and GitHub guide](https://temenosjs.github.io/temenos/guides/oauth).
