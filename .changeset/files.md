---
'temenos': minor
---

`storage.put` gains `owner`, `pii` (encrypt the bytes at rest) and `stripMetadata` (remove EXIF, GPS and
XMP from JPEG, PNG and WebP), and there is a new `storage.keep(key)`. `createApp({ storage: { scan } })`
adds an app-wide virus-scan hook (`422 FILE_REJECTED`). `DatabaseProvider` gets an optional `files`
store, and files stored inside `transaction()` are kept when it commits.
