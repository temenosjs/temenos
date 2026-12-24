# User dashboard

An app that signs people in with Better Auth can serve a page for managing them: search users, edit
their data, change roles, ban, sign them out, and see what your app knows about them. It is part of
`@temenosjs/better-auth` and runs inside your app, on your server and your database. Nothing is sent
to another service, and there is nothing else to deploy.

![A table of users with their email, role, status, joined date and two-factor state, filters above it and buttons to edit and delete](/guides/user-dashboard/users-light.png){.light-only .screenshot}
![A table of users with their email, role, status, joined date and two-factor state, filters above it and buttons to edit and delete](/guides/user-dashboard/users-dark.png){.dark-only .screenshot}

## Start it

You need an app with Better Auth: `tmn new --auth better-auth`, or `tmn add better-auth` in an
existing one, with its migrations applied.

**1. Switch it on** in `src/app.ts`. It is off unless you do.

```ts include=snippets/user-dashboard/app.ts#start
```

**2. Make yourself an administrator.**

```bash
tmn better-auth admin you@example.com            # someone who already signed up
tmn better-auth admin you@example.com --create   # a new account; prints its password once
```

The command writes to the database in `DATABASE_URL`, so run it once for each environment.
`--create` needs Better Auth's `emailAndPassword`; without it, sign up in the app first.

**3. Open it.**

```bash
tmn dev
```

Go to `http://localhost:3000/admin/users` and sign in. If you are already signed in to the app in
that browser, you are in.

![The sign-in page of the dashboard: a password form, then buttons for a passkey, a code by mail, Google and GitHub](/guides/user-dashboard/sign-in-light.png){.light-only .screenshot}
![The sign-in page of the dashboard: a password form, then buttons for a passkey, a code by mail, Google and GitHub](/guides/user-dashboard/sign-in-dark.png){.dark-only .screenshot}

## The sign-in page

It offers what your Better Auth config has, and nothing else:

| In `auth.ts` | On the page |
|---|---|
| `emailAndPassword`, `username()` | The password form |
| `emailAndPassword.sendResetPassword` | "Forgot password?", which mails a link to a page for choosing a new one |
| `socialProviders` | A button for each |
| `emailOTP()` or `magicLink()` | A code or a link by mail |
| `passkey()` from `@better-auth/passkey` | A passkey button. Browsers allow passkeys on https and on `localhost` |
| `twoFactor()` | The code from an authenticator app, a code by mail if `otpOptions.sendOTP` is set, or a backup code |
| `emailAndPassword.requireEmailVerification` | Someone with an unverified address can ask for the mail again |

With `twoFactor()`, a person can skip the second step on their device for as long as
`trustDeviceMaxAge` says, 30 days unless you change it.

The link in "Send password reset mail" on a user ends on the same page. Use the `url` your
`sendResetPassword` gets, or make your own address from its `token`.

## Work with the list

- **Table, Board or List.** The board has a column for each role: drag someone to another one to
  change their role.
- **Filters.** Role and two-factor are ready; "Add filter" offers every yes/no and choice field.
- **Columns.** "Hide" chooses them. Drag a heading to move it, or its edge to change the width. With
  the keyboard, Alt and an arrow move a column, and Shift as well makes it wider or narrower.
  "Customize" has the row height, the date style and a reset. Your browser remembers all of it.
- **Export** downloads everyone who matches the filters as a CSV file, with the fields the page may
  show. The download is written to your app's log.
- **Several at once.** Tick users to sign them out, ban or delete them together.
- **Undo.** After a change of details or role, the message offers a way back.
- **Quick actions.** Ctrl K (⌘K on a Mac) finds a person, a page or an action.

![The overview: 212 users, sign-ups per day for the last 30 days, the newest users and how people sign in](/guides/user-dashboard/overview-light.png){.light-only .screenshot}
![The overview: 212 users, sign-ups per day for the last 30 days, the newest users and how people sign in](/guides/user-dashboard/overview-dark.png){.dark-only .screenshot}

## It follows your `auth.ts`

There is no second configuration. The dashboard reads the Better Auth instance you pass, so a change
in `src/auth/auth.ts` shows up on the page:

| In `auth.ts` | On the page |
|---|---|
| `user.additionalFields` | An input of the right kind for each field, a column and, for choices and yes/no, a filter |
| `emailAndPassword`, `socialProviders`, `username()`, `twoFactor()` | The sign-in methods, on [the sign-in page](#the-sign-in-page), on each user and, with how many people use them, on the page Authentication |
| `emailAndPassword.sendResetPassword`, `emailVerification` | "Send password reset mail" and "Send verification mail" |
| `admin()` | Add user, ban, set a password, sign in as a user, and its own access control |
| `organization()` | An Organizations page, and each user's memberships and invitations |
| Tables of other Better Auth plugins that belong to a user | A tab on the user |
| All of it | The pages Authentication, Permissions and User fields, which show what is on and the settings for sign-up, passwords and sessions |

A field with `returned: false`, password hashes, tokens and other secrets never reach the browser.

![A user: name, email and the app's own fields such as card number and fines owed, with tabs for sessions, sign-in methods, organizations and loans](/guides/user-dashboard/user-light.png){.light-only .screenshot}
![A user: name, email and the app's own fields such as card number and fines owed, with tabs for sessions, sign-in methods, organizations and loans](/guides/user-dashboard/user-dark.png){.dark-only .screenshot}

## Ban, add and sign in as a user

Searching, editing, roles, sessions, data download and deleting work with a plain `role` field, which
is what `tmn new` writes. The rest needs Better Auth's `admin()` plugin and its columns. With Drizzle:

```ts
// src/auth/auth.ts
import { admin } from 'better-auth/plugins'

plugins: [admin({ defaultRole: 'member' }) /* , ... */],
```

```ts
// src/auth/schema.ts (Postgres)
export const user = pgTable('user', {
  // ...
  banned: boolean('banned').default(false),
  banReason: text('ban_reason'),
  banExpires: timestamp('ban_expires'),
})

export const session = pgTable('session', {
  // ...
  impersonatedBy: text('impersonated_by'),
})
```

```bash
tmn db generate --name admin-plugin
tmn db migrate
```

With Prisma, add the same fields to `User` and `Session` as in
[Better Auth with Prisma](/guides/better-auth-databases#tables-of-better-auth-s-plugins). MongoDB needs no change.

"Sign in as this user" opens your app as that person, to see what they see. The dashboard itself is
closed during that time, and "Back to my account" ends it.

## Options

```ts include=snippets/user-dashboard/app.ts#options
```

| Option | Default | Does |
|---|---|---|
| `prefix` | `/admin/users` | Where the page is. Change it if your app has routes there |
| `allow` | users with the role `admin` | Who may open it (`action: 'view'`) and who may change something (`action: 'change'`). Only `true` lets a person in |
| `title` | Better Auth's `appName` | The name at the top |
| `appUrl` | `/` | Where "Open the app" leads after signing in as a user |
| `userData` | none | Your app's own data: a tab title and a function that returns rows |

With the `admin()` plugin, its `adminRoles` and `adminUserIds` are the default for `allow`, and its
access control still decides what each person can do inside: a role without `user: ['ban']` does not
see the ban button, and the server refuses the call. So a role you let in with `allow`, such as
`support` above, also has to exist in the plugin, with at least `user: ['list']`.

Rank counts too: nobody changes a user who holds a right they lack themselves. A `support` role
that may edit users but not set passwords cannot edit an administrator, end their sessions, turn off
their two-factor sign-in or remove their sign-in methods (`403 NOT_PERMITTED`). Everyone can still
change their own account.

This rank rule is the dashboard's. Better Auth's own admin routes under `/api/auth/admin/` follow only the
permissions in your `auth.ts`: a role given `user: ['ban']` or `['delete']` there can use those routes on
any user, an administrator included. Give such rights only to roles you would trust with that.

```ts include=snippets/user-dashboard/app.ts#roles
```

Pass them with `admin({ ac, roles, defaultRole: 'member' })`.

An app whose users have no `role` field stops at startup with a message, unless you write `allow`.
It also stops when `role` lacks `input: false`, because anyone could then sign up as an admin.

## Who did what

Each change and each export writes a log line, `user dashboard action`, with the action, the admin and,
for a change, the user. If your app keeps an [audit log](/guides/audit-log), the same is recorded there,
where you can search it and show it. There is nothing to switch on:

| On the dashboard | In the audit log |
|---|---|
| Add, edit, delete a user | `user.created`, `user.updated`, `user.deleted` |
| Change a role, ban, unban | `user.role_changed`, `user.banned`, `user.unbanned` |
| Set a password, turn off two-factor | `user.password_set`, `user.two_factor_reset` |
| Sign someone out, end one session | `user.signed_out`, `user.session_revoked` |
| Remove a sign-in method or a passkey | `user.account_unlinked`, `user.data_removed` |
| Sign in as a user | `user.signed_in_as` |
| Send a reset or verification mail | `user.reset_mail_sent`, `user.verification_mail_sent` |
| Download a user, or the list | `user.exported`, `user.list_exported` |

```ts
await audit.list({ target: { type: 'user', id } }) // what was done to this user
await audit.list({ actorId: adminId }) // what this administrator did
```

- **Personal data stays out.** The log outlives the user, so an entry says that the name, the email or one
  of your own fields changed, not what it was. Roles, bans with their reason, and yes/no and choice fields
  keep their old and new value.
- **The change and its entry are saved together** when Better Auth uses the app's `db`, as in the
  `src/auth/auth.ts` that `tmn new` writes. If the entry cannot be written, the change is undone. A Better
  Auth instance with a connection of its own saves the change first.
- **Not recorded:** `tmn better-auth admin`, and changes your own code makes with `auth.api`, except signing
  in as a user. Call `audit.record()` next to those.

## In production

It runs in production like any other route of the app. The page comes ready-made in the package, so
your app needs no frontend build, and `tmn build --binary` includes it.

- **Set `BETTER_AUTH_URL`** to the address people use, such as `https://library.example.com`. Better
  Auth refuses sign-ins from other addresses (or list them in its `trustedOrigins`). Left at a
  localhost address in production, session cookies are sent without `Secure` and the links in reset
  mails point at localhost: the app writes an error line at start, and `tmn doctor` warns.
- **Set `TRUST_PROXY`** behind a load balancer, so sessions show the real client address and the
  [sign-in limits](/guides/auth#sign-in-limits-and-client-addresses) count per person.
- **Turn on two-factor sign-in** for administrators with Better Auth's `twoFactor()`.
- **Keep it off the public internet if you can.** Block `/admin/users` in your proxy and reach it
  over your private network, or switch it on only where you want it:
  `dashboard: env.USER_DASHBOARD`, with `USER_DASHBOARD: t.Boolean({ default: false })` in `env.ts`.

What protects it:

- The page itself holds no data. Every request for data checks the Better Auth session in the
  database, not a cached cookie, so an admin who loses the role is out at once.
- Changes are only accepted from the page's own address.
- The page loads nothing from other sites, cannot be put in a frame and is never cached.
- Every change and export is on record: see [Who did what](#who-did-what).

## When something is wrong

| You see | Do |
|---|---|
| `404` on `/admin/users` | `dashboard: true` is missing in `src/app.ts`, or `prefix` moved the page |
| "This account has no access" after signing in | Your account has another role: `tmn better-auth admin <email>` |
| `NO_ROLES` from the command | Users have no `role` field. Add `admin()` and its columns, as above |
| "Invalid origin" when signing in | `BETTER_AUTH_URL` is not the address in the browser |
| No "Ban" or "Add user" | The `admin()` plugin is not in `auth.ts`, or your role lacks the permission |

## Related

- [Login](/guides/auth): Better Auth and the other ways to sign in
- [Roles and permissions](/guides/authorization)
- [Security](/guides/security)
