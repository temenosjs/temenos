# Authorization

[Authentication](/guides/auth) says who the caller is. Authorization says what they may do. Temenos JS has three levels, from coarse to fine, and a request passes them in this order: login, role, then your own ownership check.

## Quick start

```ts include=snippets/authorization/loans.ts#routes
```

```ts include=snippets/authorization/loans.ts#service
```

| Request | Result |
|---|---|
| No login | `401 UNAUTHORIZED` |
| A member asks for `GET /loans` | `403 FORBIDDEN`: the route needs `role: 'admin'` |
| A member asks for their own loan | `200` |
| A member asks for someone else's loan | `403 FORBIDDEN`, from the service |
| An admin asks for any loan | `200` |

## The three levels

| Level | Where | Use it for |
|---|---|---|
| Login | The default for every route; `public: true` opens a route | "Only people who are signed in" |
| Role | The `role` route option, or `access` in `resource()` | "Only admins", "librarians or admins" |
| Ownership | A check in the service, or `access: { update: { owner: 'memberId' } }` in `resource()` | "Only their own loans" |

Put the rule where it can be seen and tested. A rule that depends on the data (whose loan is it?) belongs in the service, because it needs the row. A rule that depends only on the caller (are they an admin?) belongs on the route.

## Roles

Say what roles exist once, in `src/auth/user.ts`:

```ts
declare module 'temenos' {
  interface AuthUser {
    role?: 'admin' | 'member'
  }
}
```

A route with a role that was not declared is a type error. `role: ['admin', 'librarian']` allows either. Roles come from the user's own `role` or `roles` field, or from the auth provider's `roles()` when they live elsewhere (a join table, a token claim).

## Ownership with `resource()`

`resource()` has the ownership rule built in: `{ owner: 'ownerId' }` filters lists in the database, so a caller never sees or counts other people's rows, and refuses a row that is not theirs. It is filled from the logged-in user, so a client cannot claim someone else's row. See [`resource()`](/guides/resource#access).

## Defaults

| Behavior | Default |
|---|---|
| A route with no access option | Needs a login |
| Wrong role | `403 FORBIDDEN` |
| A function rule on `list` or `create` in `resource()` | Refused at startup: a list is paginated in the database, so rows cannot be checked one by one |

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `401` on a route you meant to be open | The route is not `public` | Add `public: true`, and use `currentUser()` if you need the optional user |
| `403` for a user who should have access | The role is on the user under a different field | Implement `roles()` in the provider, or store the role in `role` |
| A member sees other members' rows | The check is missing in the service | Filter by `user.id` in the query, or use `{ owner }` in `resource()` |

## Related

- [Authentication](/guides/auth)
- [Routes](/guides/routes)
- [`resource()`](/guides/resource)
- [Errors](/guides/errors)
