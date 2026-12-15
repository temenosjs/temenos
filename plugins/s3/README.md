# @temenosjs/s3

File storage for Temenos `storage` in any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, Spaces), using Bun's built-in S3 client.

```bash
bun add @temenosjs/s3
```

```ts
import { s3 } from '@temenosjs/s3'

export const app = createApp().use(s3({ bucket: 'library-files', region: 'ap-south-1' })).use(loanModule)
```

- Keys: `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. Options: `bucket`, `region`, `endpoint`, `virtualHostedStyle`, `publicRead`.
- `storage.signedUrl()` is a presigned URL; `storage.presignUpload()` a presigned `PUT` (no size limit possible).

See the [storage guide](https://temenosjs.github.io/temenos/guides/storage).
