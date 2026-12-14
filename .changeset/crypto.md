---
'temenos': minor
'@temenosjs/drizzle': minor
---

New `temenos/crypto`: `hash()` and `verify()` for passwords (argon2id), `encrypt()`, `decrypt()` and
`reencrypt()` for data you must read back (AES-256-GCM). The key is `ENCRYPTION_KEY`; rotate it by
moving the old key to `ENCRYPTION_KEYS_PREVIOUS`, because every stored value names the key that made it.
`encrypted()` now uses it, so its values are `v2:` (old `v1:` values still read), and it no longer
takes a `key` option: the key comes from the environment.
