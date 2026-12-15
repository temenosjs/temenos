# @temenosjs/oauth

Sign in with Google or GitHub, and keep people signed in with a signed cookie. No password, no user table in the plugin.

```bash
bun add @temenosjs/oauth      # or: tmn add oauth
```

```ts
import { github, google, oauth } from '@temenosjs/oauth'

export const app = createApp()
  .use(oauth({
    providers: [google(), github()],
    onLogin: async (profile) => {
      const member = await memberService.findOrCreate(profile.provider, profile.id, profile.email)
      return { id: member.id, role: member.role }
    },
  }))
  .use(loanModule)
```

- Routes: `GET /auth/{provider}/login[?redirect=/path]`, `GET /auth/{provider}/callback`, `POST /auth/logout`.
- `SESSION_SECRET` (32+ characters) signs the cookie; credentials from `GOOGLE_CLIENT_ID/SECRET` and `GITHUB_CLIENT_ID/SECRET`.
- `onLogin` returns your user (or `null` to refuse). The session cannot be revoked before it expires.

See the [auth guide](https://temenosjs.github.io/temenos/guides/auth).
