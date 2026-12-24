# @temenosjs/azure-blob

Keeps your app's files in an [Azure Blob Storage](https://azure.microsoft.com/products/storage/blobs) container. Your code calls `storage.put`, `storage.signedUrl` and the rest of [`storage`](https://temenosjs.github.io/temenos/guides/storage); this plugin says where the files go. It talks to Azure's REST API directly, so there is no SDK to install.

## Install

```bash
bunx temenos add azure-blob
```

This adds the package, writes `.use(azureBlob({ container: env.AZURE_CONTAINER }))` in `src/app.ts`, declares `AZURE_CONTAINER` in `src/config/env.ts` and lists the account's variables in `.env.example`.

## Set it up

1. Create a storage account in the Azure portal.
2. Create a container in it, with private access. The plugin does not create it for you.
3. Open the storage account's **Access keys** and copy one of the two keys. A key opens the whole storage account, so give the app an account of its own.
4. Put the values in `.env`, and in your host's settings for production:

   ```bash
   AZURE_CONTAINER=library-files
   AZURE_STORAGE_ACCOUNT=librarystorage
   AZURE_STORAGE_KEY=...
   ```

## Usage

Add the plugin before the modules that store files:

```ts
// src/app.ts
import { azureBlob } from '@temenosjs/azure-blob'
import { createApp } from 'temenos'
import { env } from './config/env'
import { coverRoutes } from './modules/books/covers.routes'
export const app = createApp()
  .use(azureBlob({ container: env.AZURE_CONTAINER })) // AZURE_STORAGE_ACCOUNT, AZURE_STORAGE_KEY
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
- `storage.signedUrl` answers a SAS link: it works for anyone who has it, until it expires.

### Large files: upload straight to the container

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

Azure wants one more header than other services, `x-ms-blob-type`:

```js
// in the browser
const { key, url } = await (await fetch('/videos/upload', { method: 'POST' })).json()
await fetch(url, {
  method: 'PUT',
  headers: { 'content-type': 'video/mp4', 'x-ms-blob-type': 'BlockBlob' },
  body: file,
})
```

A link cannot limit the size of an upload, so the second route checks it. For uploads from a browser, allow `PUT` from your site's address in the storage account's CORS settings.

## Options

| Option | Default | What it does |
|---|---|---|
| `container` | required | The container's name. It must exist |
| `endpoint` | the account's address | Another address, for the Azurite emulator |

## Environment variables

| Variable | What it is |
|---|---|
| `AZURE_STORAGE_ACCOUNT` | The storage account's name |
| `AZURE_STORAGE_KEY` | One of its two access keys |

The app does not start without them.

## When it fails

A refused call throws `AzureBlobError` with the `status`, Azure's own `code`, and `retryable`, which is `true` for 408, 429 and 5xx. Uncaught, the client gets a `500` and the error is in the log.

| `code` | Why | Fix |
|---|---|---|
| `ContainerNotFound` | The container does not exist | Create it, or fix `AZURE_CONTAINER` |
| `AuthenticationFailed` | Wrong key, or the machine's clock is off | Copy the key again, and check the clock |
| `MissingRequiredHeader` on an upload | `x-ms-blob-type` was not sent | Send it, as above |

## Testing

`testApp()` keeps files in memory, so tests need no Azure account:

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

The plugin still reads its variables when the app is made. Give it placeholders in `.env.test`, which `bun test` reads. The key must be base64:

```bash
# .env.test
AZURE_CONTAINER=test
AZURE_STORAGE_ACCOUNT=test
AZURE_STORAGE_KEY=dGVzdA==
```

To try the real API on your machine, run the Azurite emulator and pass `endpoint: 'http://127.0.0.1:10000/devstoreaccount1'`.

See the [storage guide](https://temenosjs.github.io/temenos/guides/storage) for personal documents, virus scanning and the table that remembers files.
