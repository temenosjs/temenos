---
'temenos': minor
---

The `Auth` contract is finalized: `getSession(request)` returns `{ user, session? }` (the new
`AuthSession` type), `roles(user)` is now actually consulted by the `role` option and
`resource()`'s `access` when a provider has one, and `cookieBased` stays for the CSRF checks.
`mount()` is removed — a provider serves its own routes through its plugin's `routes` field, which
runs when the plugin is added; a contract method ran too late to add routes at all.
