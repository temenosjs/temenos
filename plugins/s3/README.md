# @temenosjs/s3

Keeps your app's files in an S3 bucket: Amazon S3, or any service that speaks its API (Cloudflare R2, DigitalOcean Spaces, MinIO). Your code calls `storage.put`, `storage.signedUrl` and the rest of [`storage`](https://temenosjs.github.io/temenos/guides/storage); this plugin says where the files go. It uses Bun's own S3 client, so there is no SDK to install.

## Install

```bash
bunx temenos add s3
```

This adds the package, writes `.use(s3({ bucket: env.S3_BUCKET }))` in `src/app.ts`, declares `S3_BUCKET` in `src/config/env.ts` and lists the keys in `.env.example`.

## Set it up

1. Create a bucket and leave it private. The app hands out short-lived links, so files need not be public.
2. Create an access key that can use this bucket only. On AWS, make an IAM user with this policy, then create an access key for it:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
         "Resource": "arn:aws:s3:::library-files/*"
       },
       {
         "Effect": "Allow",
         "Action": "s3:ListBucket",
         "Resource": "arn:aws:s3:::library-files"
       }
     ]
   }
   ```

   `s3:ListBucket` lets S3 answer "no such file" for a missing file. Without it S3 answers "access denied".

3. Put the values in `.env`, and in your host's settings for production:

   ```bash
   S3_BUCKET=library-files
   S3_ACCESS_KEY_ID=AKIA...
   S3_SECRET_ACCESS_KEY=...
   ```

### Cloudflare R2, Spaces and MinIO

Give the service's address as `endpoint`:

```ts
// Cloudflare R2
s3({ bucket, region: 'auto', endpoint: `https://${accountId}.r2.cloudflarestorage.com` }),
// DigitalOcean Spaces
s3({ bucket, region: 'blr1', endpoint: 'https://blr1.digitaloceanspaces.com' }),
// MinIO on your machine
s3({ bucket, region: 'us-east-1', endpoint: 'http://localhost:9000' }),
```

For R2, open R2 in the Cloudflare dashboard and choose Manage next to API Tokens. Create a token with "Object Read & Write" for this bucket. The secret is shown once.

## Usage

Add the plugin before the modules that store files:

```ts
// src/app.ts
import { s3 } from '@temenosjs/s3'
import { createApp } from 'temenos'
import { env } from './config/env'
import { coverRoutes } from './modules/books/covers.routes'
export const app = createApp()
  .use(s3({ bucket: env.S3_BUCKET, region: 'ap-south-1' })) // S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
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
- `storage.signedUrl` answers a link that works for anyone who has it, until it expires.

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

S3 cannot limit the size of such an upload, so the second route checks it. For uploads from a browser, allow `PUT` from your site's address in the bucket's CORS settings.

## Options

| Option | Default | What it does |
|---|---|---|
| `bucket` | required | The bucket's name |
| `region` | the service's default | The bucket's region, such as `ap-south-1` |
| `endpoint` | Amazon S3 | The address of another S3-compatible service |
| `virtualHostedStyle` | `false` | Puts the bucket in the host name (`library-files.example.com`) instead of the path |
| `publicRead` | `false` | Gives files stored with `private: false` the `public-read` ACL. Leave it off where ACLs are switched off, as on new AWS buckets, and on R2 |

## Environment variables

| Variable | What it is |
|---|---|
| `S3_ACCESS_KEY_ID` | The access key's id |
| `S3_SECRET_ACCESS_KEY` | The access key's secret |

The app does not start without them.

## When it fails

| What you see | Why | Fix |
|---|---|---|
| `AccessDenied` in the log, `500` to the client | The key may not do this, or is for another bucket | Check the policy above |
| `NoSuchBucket` | Wrong name, region or `endpoint` | Compare them with the bucket's page |
| A link answers `SignatureDoesNotMatch` | The upload was sent with another `Content-Type` than the one asked for | Send the same type to the link |
| The browser says CORS | The bucket does not allow your site | Add your site to the bucket's CORS settings |

## Testing

`testApp()` keeps files in memory, so tests need no bucket:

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

The plugin still reads its variables when the app is made. Give it placeholders in `.env.test`, which `bun test` reads:

```bash
# .env.test
S3_BUCKET=test
S3_ACCESS_KEY_ID=test
S3_SECRET_ACCESS_KEY=test
```

See the [storage guide](https://temenosjs.github.io/temenos/guides/storage) for personal documents, virus scanning and the table that remembers files.
