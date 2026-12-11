---
'temenos': patch
---

A route marked `public: true` no longer breaks the types of the rest of its handler: `body`, `params`
and `query` were `never` whenever the route also declared a schema. On such a route `user` is now typed
`never` (it was `undefined`); it is still unusable, and `currentUser()` is still how a public route
reads the optional login.
