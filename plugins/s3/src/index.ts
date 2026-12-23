import { S3Client } from 'bun'
import { definePlugin, Storage, t } from 'temenos'
import { keyProblem } from './key'

/** Returns `key`, or throws when it could not stay one object inside the bucket. */
function checked(key: string): string {
  const problem = keyProblem(key)
  if (problem) throw new Error(`@temenosjs/s3: not a valid object key: ${problem}`)
  return key
}

/**
 * Stores files in an S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, DigitalOcean Spaces…)
 * with Bun's built-in S3 client. Credentials come from `S3_ACCESS_KEY_ID` and
 * `S3_SECRET_ACCESS_KEY`.
 *
 * Private files (the default) are reached through `storage.signedUrl()`; `storage.presignUpload()`
 * gives a URL a client can `PUT` a file to directly. A presigned `PUT` cannot enforce a maximum
 * size (that needs a POST policy, which Bun's client does not make): check the size in your
 * confirm route with `storage.get()`.
 *
 * @example
 * // src/app.ts
 * import { s3 } from '@temenosjs/s3'
 *
 * export const app = createApp().use(s3({ bucket: 'library-files', region: 'ap-south-1' })).use(loanModule)
 */
export const s3 = definePlugin({
  name: 's3',
  temenos: '^1',
  provides: Storage,
  options: t.Object({
    bucket: t.String({ minLength: 1 }),
    region: t.Optional(t.String()),
    /** For S3-compatible services: `https://<account>.r2.cloudflarestorage.com`, `http://localhost:9000`. */
    endpoint: t.Optional(t.String()),
    /** Use `bucket.endpoint` hosts instead of `endpoint/bucket` paths (AWS default style). */
    virtualHostedStyle: t.Boolean({ default: false }),
    /** Give files stored with `private: false` the `public-read` ACL (not every service supports ACLs). */
    publicRead: t.Boolean({ default: false }),
  }),
  env: {
    S3_ACCESS_KEY_ID: t.String({ minLength: 1 }),
    S3_SECRET_ACCESS_KEY: t.String({ minLength: 1, secret: true }),
  },
  setup: ({ provide, options, env }) => {
    const client = new S3Client({
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      bucket: options.bucket,
      virtualHostedStyle: options.virtualHostedStyle,
      ...(options.region && { region: options.region }),
      ...(options.endpoint && { endpoint: options.endpoint }),
    })
    provide(Storage, {
      async put(file, { key, folder, private: isPrivate = true, contentType } = {}) {
        const name = checked(key ?? `${folder ? `${folder}/` : ''}${crypto.randomUUID()}`)
        const type = contentType || (file instanceof Blob ? file.type : '') || undefined
        await client.write(name, file, {
          ...(type && { type }),
          ...(!isPrivate && options.publicRead && { acl: 'public-read' as const }),
        })
        return { key: name }
      },
      async get(key) {
        const file = client.file(checked(key))
        try {
          const stat = await file.stat()
          return new Blob([await file.arrayBuffer()], stat.type ? { type: stat.type } : {})
        } catch (error) {
          const code = (error as { code?: string }).code
          if (code === 'NoSuchKey' || code === 'NotFound' || code === 'ERR_S3_MISSING_KEY')
            return null
          if (/not ?found|NoSuchKey|404/i.test(String((error as Error).message))) return null
          throw error
        }
      },
      async delete(key) {
        await client.delete(checked(key))
      },
      async signedUrl(key, { expiresIn = 900 } = {}) {
        return client.presign(checked(key), { expiresIn, method: 'GET' })
      },
      async presignUpload(key, { expiresIn = 900, contentType } = {}) {
        return {
          url: client.presign(checked(key), {
            expiresIn,
            method: 'PUT',
            ...(contentType && { type: contentType }),
          }),
        }
      },
    })
  },
})
