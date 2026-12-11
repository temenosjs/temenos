# Hashing and encryption

`temenos/crypto` has two tools, and the difference matters:

| | For | Reversible? |
|---|---|---|
| `hash(password)` / `verify(password, stored)` | Passwords | No. You can only check a guess |
| `encrypt(text)` / `decrypt(stored)` | Data you must read back (a token, a phone number) | Yes, with the key |

```ts include=snippets/crypto/crypto.ts#login
```

## Passwords

`hash()` gives an argon2id hash, salted, so the same password never hashes the same way twice.
`verify()` answers `true` or `false` and never throws, whether the password is wrong or the stored
value is not a hash at all; it also reads bcrypt hashes, so you can move users over from an older
system without a password reset. Answer "no such member" and "wrong password" the same way, as above.

## Encrypting data

`encrypt()` uses AES-256-GCM with a fresh IV each time, so the same text never looks the same, and
`decrypt()` refuses a value that was changed. The `encrypted()` column
([columns](columns.md)) uses these for you; call them directly for data that is not a column.

The key is **`ENCRYPTION_KEY`**: 32 bytes as base64 (or 64 hex characters). Generate one with
`openssl rand -base64 32`. Keep it out of the repository, and declare it in your `env` with
`secret: true` so it is never logged. Lose it and the data is gone; back it up with your secrets.

## Rotating the key

Every stored value names the key that made it (a short fingerprint, never the key). To rotate:

1. Generate a new key.
2. Set `ENCRYPTION_KEY` to the new key, and `ENCRYPTION_KEYS_PREVIOUS` to the old one (several old
   keys are comma separated). Deploy. New writes use the new key; old values still read.
3. Re-save old values at your leisure with `reencrypt()`:

```ts include=snippets/crypto/crypto.ts#rotate
```

4. When nothing is on the old key any more, remove it from `ENCRYPTION_KEYS_PREVIOUS`.

`reencrypt()` leaves a value already on the current key alone, so it is safe to run twice.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Encryption needs a key` | `ENCRYPTION_KEY` is not set | Set it |
| `not a 32-byte key` | Wrong length or not base64/hex | `openssl rand -base64 32` |
| `ENCRYPTION_KEYS_PREVIOUS entry #2` is named | That old key is malformed | Fix that entry |
| `encrypted with key 1a2b3c4d, which is not configured` | The old key was dropped too early | Put it back in `ENCRYPTION_KEYS_PREVIOUS` |
| `could not be decrypted` | The stored text was changed, or the key is not the one that made it | Restore the value; check the key |
| `decrypt() cannot read this value` | The text was not written by `encrypt()` | Backfill through the app, not SQL |
