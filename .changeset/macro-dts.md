---
'temenos': patch
---

The `errors` route macro now declares a return type that satisfies Elysia's `MacroProperty`, so the
`.d.ts` files Temenos ships compile for consumers with `skipLibCheck: false`. Behaviour, route
options and typed error codes are unchanged.
