# @temenosjs/gcs

Keeps your app's files in a [Google Cloud Storage](https://cloud.google.com/storage) bucket. Your code calls `storage.put`, `storage.signedUrl` and the rest of [`storage`](https://temenosjs.github.io/temenos/guides/storage); this plugin says where the files go. It talks to Google's JSON API directly, so there is no SDK to install.

## Install

```bash
bunx temenos add gcs
```

This adds the package, writes `.use(gcs({ bucket: env.GCS_BUCKET }))` in `src/app.ts`, declares `GCS_BUCKET` in `src/config/env.ts` and lists `GCS_CREDENTIALS` in `.env.example`.

## Set it up

1. Create a bucket in the Google Cloud console and leave it private.
2. Create a service account and give it the role **Storage Object User** (`roles/storage.objectUser`) on this bucket. It can read, write and delete files there, and nothing else.
3. Create a JSON key for the service account and download it. Put the whole file, on one line, in `.env`:

   ```bash
   GCS_BUCKET=library-files
   GCS_CREDENTIALS={"type":"service_account","project_id":"library", ...}
   ```

   `jq -c . key.json` prints a file on one line. Never commit the key.

### On Google Cloud, without a key

On Cloud Run, GKE and Compute Engine you can leave `GCS_CREDENTIALS` out. The plugin then uses the account the app runs as. Reading, writing and deleting work. `storage.signedUrl` and `storage.presignUpload` do not, because only a key can sign a link.

## Usage

Add the plugin before the modules that store files:

```ts
// src/app.ts
import { gcs } from '@temenosjs/gcs'
import { createApp } from 'temenos'
import { env } from './config/env'
import { coverRoutes } from './modules/books/covers.routes'
export const app = createApp()
  .use(gcs({ bucket: env.GCS_BUCKET })) // GCS_CREDENTIALS
  .use(coverRoutes)
```

A route that stores a picture, and one that gives a link to it:

```ts
// src/modules/books/covers.routes.ts
import { routes, storage, t } from 'temenos'

export const coverRoutes = routes('/covers')
  .post(
    '/',
    async ({ body }) => {
      const { key, size } = await storage.put(body.file, {
        folder: 'covers',
        allow: ['image/png', 'image/jpeg'], // checked on the file's real bytes
        maxSize: '5mb',
      })
      return { key, size } // save the key with the book: it is how you find the file again
    },
    { body: t.Object({ file: t.File({ maxSize: '5m' }) }), bodyLimit: '6mb' },
  )
  .get(
    '/link',
    async ({ query }) => ({ url: await storage.signedUrl(query.key, { expiresIn: '10m' }) }),
    // the whole shape of a key that storage.put made: a pattern left open at the end would accept any path
    { query: t.Object({ key: t.String({ pattern: '^covers/[0-9a-f-]{36}\\.(png|jpg)$' }) }) },
  )
```

- `storage.put` checks the size and the file's real bytes, then answers with the `key`. Save the key in your database.
- `storage.signedUrl` answers a link that works for anyone who has it, until it expires. Google allows at most 7 days.

### Large files: upload straight to the bucket

The client asks for an address, sends the file there with an HTTP `PUT`, and then tells your app:

```ts
// src/modules/books/videos.routes.ts
import { errors, routes, storage, t } from 'temenos'

export const VideoError = errors({
  NOT_UPLOADED: [404, 'Upload the file first'],
  TOO_LARGE: [413, 'A video is at most 50 MB'],
})

export const videoRoutes = routes('/videos', { errors: VideoError })
  // 1. the client asks for an address and sends the file there with an HTTP PUT
  .post('/upload', () =>
    storage.presignUpload({ folder: 'videos', contentType: 'video/mp4', expiresIn: '10m' }),
  )
  // 2. then it tells you, and you check what arrived
  .post(
    '/confirm',
    async ({ body }) => {
      const file = await storage.get(body.key)
      if (!file) throw VideoError.NOT_UPLOADED()
      if (file.size > 50_000_000) {
        await storage.delete(body.key)
        throw VideoError.TOO_LARGE()
      }
      return { key: body.key, size: file.size }
    },
    // the whole shape of a key that storage.presignUpload made, closed at both ends
    { body: t.Object({ key: t.String({ pattern: '^videos/[0-9a-f-]{36}\\.mp4$' }) }) },
  )
```

```js
// in the browser
const { key, url } = await (await fetch('/videos/upload', { method: 'POST' })).json()
await fetch(url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: file })
```

Google does not limit the size of such an upload, so the second route checks it. For uploads from a browser, allow `PUT` from your site's address in the bucket's CORS configuration.

## Options

| Option | Default | What it does |
|---|---|---|
| `bucket` | required | The bucket's name |
| `publicRead` | `false` | Gives files stored with `private: false` the `publicRead` ACL. The service account then needs `roles/storage.objectAdmin`. Leave it off for a bucket with uniform bucket-level access, which refuses ACLs |
| `endpoint` | Google's | The address of an emulator |

## Environment variables

| Variable | What it is |
|---|---|
| `GCS_CREDENTIALS` | The JSON of a service account key. Optional on Google Cloud |

## When it fails

A refused call throws `GcsError` with the `status` Google sent. `retryable` is `true` for 408, 429 and 5xx: the same call may work in a moment. Uncaught, the client gets a `500` and the error is in the log.

| What you see | Why | Fix |
|---|---|---|
| Status 403 | The account may not use this bucket | Give it Storage Object User on the bucket |
| Status 404 on a write | Wrong bucket name | Check `GCS_BUCKET` |
| Status 400 with `publicRead: true` | The bucket has uniform access and refuses ACLs | Turn `publicRead` off |
| `signedUrl` fails on Cloud Run | There is no key to sign with | Set `GCS_CREDENTIALS` |

## Testing

`testApp()` keeps files in memory, so tests need no bucket and no key:

```ts
it('keeps a cover and hands out a link to it', async () => {
  const t = testApp(app) // files stay in memory: no bucket, no keys
  const file = new File([PNG], 'cover.png', { type: 'image/png' })

  const saved = await t.as('asha').covers.post({ file })
  expect(saved.status).toBe(201)
  expect(t.storage.files.has(saved.data?.key ?? '')).toBe(true)
  await t.stop()
})
```

`GCS_BUCKET` is part of your app's environment, so give it a placeholder in `.env.test`, which `bun test` reads:

```bash
# .env.test
GCS_BUCKET=test
```

To try the real API on your machine, run the emulator `fsouza/fake-gcs-server` and pass its address as `endpoint`.

See the [storage guide](https://temenosjs.github.io/temenos/guides/storage) for personal documents, virus scanning and the table that remembers files.
