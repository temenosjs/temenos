---
"@temenosjs/jwt": patch
---

`jwt({ jwks })` reads its URL on first use instead of when the app loads, so a gateway built as `jwt({ jwks: \`${env.MEMBERS_URL}/.well-known/jwks.json\` })` no longer stops `tmn gen infra` from reading its environment. A `jwks` value that is not a URL now answers `500` with the cause in the log, instead of treating every token as nobody.
