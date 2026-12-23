# File storage and uploads

`storage` keeps files. With no storage plugin it uses the local disk, so development needs no
setup; add `@temenosjs/s3` to keep files in a bucket.

## Upload a file

```ts include=snippets/storage/storage.ts#upload
```

Two checks, on purpose. `t.File({ type, maxSize })` is the early HTTP check on the upload (Elysia
also reads the file's bytes for it, a mismatch is a `400`). `storage.put` is the guarantee: it reads the
bytes itself, finds the real type, and applies `allow` and `maxSize` wherever the file came from.

- A file whose bytes are not an allowed type is a `415` (`UNSUPPORTED_MEDIA_TYPE`). A file whose
  bytes are of a type it did not claim (a PDF sent as `image/png`) is a `415` too. A type that
  cannot be read from the bytes cannot pass an `allow` list.
- A file over `maxSize` is a `413` (`PAYLOAD_TOO_LARGE`). A route that accepts large uploads also
  raises its own `bodyLimit` (see [Limits](limits.md)); the default body limit is 1 MB.
- `allow` takes media types and patterns such as `image/*`. Known types: PNG, JPEG, GIF, WebP, AVIF,
  HEIC, PDF, ZIP (and DOCX/XLSX/PPTX by their declared type), gzip, MP3, WAV, OGG, MP4, WebM, text
  (also CSV and JSON by their declared type) and SVG.
- The key is random (`covers/<uuid>.png`): users never choose a path. Keep it; it is the only
  handle to the file. `storage.put` returns `{ key, size, contentType }`.
- Files are **private** by default. `signedUrl(key, { expiresIn })` gives a link that works for
  that long (seconds or a duration such as `'1h'`; 900 s by default); `{ private: false }` makes a public file whose link does not expire.

## Remember files: the `files` table

```ts
// src/database/schema.ts
import { filesTable } from '@temenosjs/drizzle'
export const files = filesTable() // generate a migration for it

// src/app.ts
app.use(drizzle(db, { files }))
```

With the table every `storage.put` writes a row (key, size, type, `private`, `pii`, and the
`owner` you pass: `storage.put(file, { owner: { type: 'member', id } })`), so "all of this member's
files" is a query. The row is written first, on its own connection, as **pending**. A file stored
inside `transaction()` is **kept** automatically when the outermost transaction commits; if it rolls
back, the row stays pending. Outside a transaction, call `await storage.keep(key)` once the thing the
file belongs to is saved. An hourly job (`files-cleanup`, run once across instances) deletes files
still pending after 24 hours, which are the uploads nobody claimed. `storage.delete` removes the row.

## Personal documents (`pii`)

`storage.put(file, { pii: true })` encrypts the bytes (AES-256-GCM with `ENCRYPTION_KEY`, the same
keys and rotation as [`temenos/crypto`](crypto.md)) before they reach the provider. The key ends in
`.enc`, the file is always private, and `storage.get(key)` returns the decrypted file with its
original type. `storage.signedUrl` refuses these keys, because a link would serve ciphertext: send
the file from your own route, after checking who may see it.

## Metadata and scanning

`storage.put(file, { stripMetadata: true })` removes EXIF (including GPS position), XMP and comments
from JPEG, PNG and WebP by editing the file's structure; the pixels are not re-encoded. A JPEG's EXIF
orientation goes with it, so a photo that relied on that flag can show sideways: rotate on upload if
that matters. Other types are stored unchanged.

To scan uploads for malware, give `createApp` one function:

```ts
createApp({
  storage: {
    scan: async (file, { contentType, size }) => {
      const clean = await antivirus.check(await file.arrayBuffer())
      return clean // false, or throwing, rejects the file
    },
  },
})
```

It runs on every `storage.put` after the type and size checks and metadata stripping, before
encryption, and a rejected file is a `422` with code `FILE_REJECTED`; nothing is stored. The error
message is generic; what the scanner threw is logged.

## Local storage

Files live in `./storage` (change it with `STORAGE_DIR`). Private files are served by the app at
`/_storage/<key>?expires=…&sig=…`, signed with `STORAGE_SECRET` (or `ENCRYPTION_KEY`); links are
relative, so a browser prefixes the API's origin. In production set the secret; in development a
random one is used, so links stop working when the process restarts. HTML and SVG are always sent as
downloads, and every file is sent with `X-Content-Type-Options: nosniff`.

The local provider is for a single server: with several instances they need shared disk. Use S3 then.

## S3 and compatible services

`tmn add s3` adds the plugin, with `S3_BUCKET` and the keys in `.env.example`. The options:

```ts
import { s3 } from '@temenosjs/s3'

app.use(s3({ bucket: 'library-files', region: 'ap-south-1' }))
// S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY in the environment
// R2 / MinIO / Spaces: s3({ bucket, endpoint: 'https://…' })
```

`signedUrl` is a presigned S3 URL. `publicRead: true` gives files stored with `private: false` the
`public-read` ACL (some services do not support ACLs).

## Google Cloud Storage

```ts
import { gcs } from '@temenosjs/gcs'

app.use(gcs({ bucket: 'library-files' })) // GCS_CREDENTIALS = the service account key file's JSON
```

`@temenosjs/gcs` talks to the JSON API directly. With `GCS_CREDENTIALS` it signs in as that service account; without
it, on Cloud Run, GKE or Compute Engine, it uses the workload's own account through the metadata server. Reading,
writing and deleting work both ways, but **`signedUrl` and `presignUpload` need the key file**: only the key can sign
a link (V4 signatures, up to 7 days). `publicRead: true` sets the `publicRead` ACL on files stored with
`private: false`; leave it off for a bucket with uniform bucket-level access, which refuses ACLs. `endpoint` points
at an emulator. Errors are `GcsError` (`retryable` for 408, 429 and 5xx).

## Azure Blob Storage

```ts
import { azureBlob } from '@temenosjs/azure-blob'

app.use(azureBlob({ container: 'library-files' })) // AZURE_STORAGE_ACCOUNT and AZURE_STORAGE_KEY
```

`@temenosjs/azure-blob` signs requests with the storage account's key (Shared Key) and makes service SAS links for
`signedUrl` and `presignUpload`. The container must already exist. A client that uploads to a `presignUpload`
URL sends a `PUT` with the header `x-ms-blob-type: BlockBlob`. `endpoint` replaces the account's address; use
`http://127.0.0.1:10000/devstoreaccount1` for the Azurite emulator. Errors are `AzureBlobError` (with Azure's
`code`; `retryable` for 408, 429 and 5xx).

Tests for both run against emulators: `docker compose up -d gcs azurite`.

### Large files: direct upload

```ts
const { key, url } = await storage.presignUpload({ folder: 'videos', contentType: 'video/mp4', expiresIn: 600 })
// the client PUTs the file to `url` with that Content-Type; later your confirm route checks it:
const file = await storage.get(key)
```

The bytes skip your server. A presigned `PUT` cannot limit the size or check the bytes, so a confirm
route should `storage.get(key)`, check what it needs, and `storage.delete(key)` if it does not pass.
The local provider has no direct upload.

### Keys that come from a client

A key is a relative path of plain parts. `storage.get`, `delete`, `signedUrl` and `keep` answer 400
(`INVALID_STORAGE_KEY`) for a key that is empty, starts with `/`, has a `.` or `..` part, a backslash
or a control character, or is longer than 1024 characters, with every provider. That keeps a key
inside your bucket or container; it does not decide whose file it is. When a route takes a key from
the client, validate its whole shape with a pattern closed at both ends, such as
`t.String({ pattern: '^videos/[0-9a-f-]{36}\\.mp4$' })` (a pattern such as `^videos/` accepts
anything after the prefix), and check that the file belongs to the caller: look the key up in your
own table or in the `files` table's owner.

## In tests

`testApp` stores files in memory: `t.storage.files` is a map from key to blob.
