---
"temenos": minor
"@temenosjs/jwt": minor
"@temenosjs/nats": patch
---

Security across services (ADR-116). `@temenosjs/jwt`: `jwt({ privateKey })` signs in users with a key pair and serves `/.well-known/jwks.json`, `sign({ privateKey })`, `previousKeys` for rotation; other services verify with `jwt({ jwks })`. Messages carry the acting user signed with `SERVICE_SECRET`, so listeners run as the same user, roles included. Contract fields marked `encrypt: true` travel encrypted with `MESSAGE_ENCRYPTION_KEY`; fields marked `pii`, `secret` or `encrypt` are redacted in logs and `tmn dlq`. New `tmn contracts permissions`: a NATS user per service that may publish only what its code emits or sends. `@temenosjs/nats` now sends the user and password of `nats://user:pass@host` (the client ignored them).
